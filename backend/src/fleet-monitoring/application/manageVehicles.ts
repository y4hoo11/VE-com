// fleet-monitoring/application/manageVehicles.ts
// 車両の登録・編集・削除（管理者だけ。役割は入口の HTTP のルートで確かめる）と、【仮】テスト用のオンライン切り替え。
// 値のルールは domain（packages/domain/src/fleet-monitoring/vehicleRegistration.ts・vehicleCopy.ts の decideTestOnline）。理由はコードで返す
import {
  VehicleStatus,
  decideTestOnline,
  isValidVehicleId,
  normalizeVehicleId,
  readVehicleInput,
  type VehicleInputRefusal,
} from '@ve-con/domain';
import type { FleetEventPublisher } from './events';
import type { Clock, FleetUnitOfWork, FleetVehicleLog, FleetVehicles, TestOnlineStore, VehicleRecord } from './ports';

export type VehicleRefusal = VehicleInputRefusal | 'ALREADY_EXISTS' | 'VEHICLE_NOT_FOUND' | 'HAS_ACTIVE_TASKS' | 'IN_EMERGENCY';

export type VehicleResult = { kind: 'refused'; reason: VehicleRefusal } | { kind: 'done'; vehicle: VehicleRecord };

type VehicleBody = { id?: unknown; name?: unknown; cameraUrl?: unknown; camera2Url?: unknown };

/** 状態の書き換えを、読んだ状態のときだけにして、ほかの書き込みと重なったらやり直す回数 */
const MAX_ATTEMPTS = 5;

export function makeManageVehicles(deps: {
  uow: FleetUnitOfWork;
  vehicles: FleetVehicles;
  testOnline: TestOnlineStore;
  vehicleLog: FleetVehicleLog;
  events: FleetEventPublisher;
  clock: Clock;
}) {
  const refused = (reason: VehicleRefusal): VehicleResult => ({ kind: 'refused', reason });

  return {
    /** 登録する。まだ一度も通信していないので、通信断で登録する（定期報告が届けば自動で切り替わる。FLEET-040・041） */
    async register(body: VehicleBody): Promise<VehicleResult> {
      const id = normalizeVehicleId(body.id);
      if (!isValidVehicleId(id)) return refused('INVALID_ID');
      const input = readVehicleInput(body);
      if ('refusal' in input) return refused(input.refusal);
      if (await deps.vehicles.exists(id)) return refused('ALREADY_EXISTS');
      const vehicle = await deps.vehicles.create({ id, status: VehicleStatus.OFFLINE, ...input });
      deps.events.publish([{ type: 'VehiclesChanged' }]);
      return { kind: 'done', vehicle };
    },

    /** 表示名と、送られたカメラの URL だけを変える */
    async update(id: string, body: VehicleBody): Promise<VehicleResult> {
      const input = readVehicleInput(body);
      if ('refusal' in input) return refused(input.refusal);
      if (!(await deps.vehicles.exists(id))) return refused('VEHICLE_NOT_FOUND');
      const vehicle = await deps.vehicles.update(id, input);
      deps.events.publish([{ type: 'VehicleCopyChanged', change: { id, name: input.name, cameraUrl: vehicle.cameraUrl, camera2Url: vehicle.camera2Url } }]);
      return { kind: 'done', vehicle };
    },

    /**
     * 削除する。割り当て済み・実行中のタスクがある車両は消せない。消しても、その車両の記録と、担当したタスクの担当車両は残す（FLEET-066）。
     * 車両の行をロックしてから数える（その間に割り当てられないように。ロックの順番は 車両 → タスク）
     */
    async remove(id: string): Promise<{ kind: 'refused'; reason: VehicleRefusal } | { kind: 'done' }> {
      const result = await deps.uow.run(async ({ vehicles }) => {
        if (!(await vehicles.lock(id))) return refused('VEHICLE_NOT_FOUND');
        if ((await vehicles.countActiveTasks(id)) > 0) return refused('HAS_ACTIVE_TASKS');
        await vehicles.delete(id);
        return null;
      });
      if (result) return result as { kind: 'refused'; reason: VehicleRefusal };
      deps.events.publish([{ type: 'VehiclesChanged' }]);
      return { kind: 'done' };
    },

    /**
     * 【仮】テスト用：手でオンライン・オフラインにする（実機なしで画面の動きを確かめるため）。
     * オンラインにした車両は、定期報告が来なくても通信断にしない（サーバーを再起動すると元に戻る）
     */
    async setTestOnline(id: string, online: boolean, actorName: string): Promise<VehicleResult> {
      for (let attempt = 1; ; attempt++) {
        const v = await deps.vehicles.findById(id);
        if (!v) return refused('VEHICLE_NOT_FOUND');
        const decision = decideTestOnline(v.status, online);
        if ('refusal' in decision) return refused(decision.refusal);
        // 読んだあとに状態が変わっていたら、何も書かずに読み直す
        const updated = await deps.vehicles.changeStatusIf(id, v.status, { status: decision.next, ...(online ? { lastHeartbeat: deps.clock.now() } : {}) });
        if (!updated) {
          if (attempt >= MAX_ATTEMPTS) throw new Error(`車両 ${id} の状態が書き換えの間に変わり続けたため、切り替えられませんでした`);
          continue;
        }
        deps.testOnline.set(id, online);
        deps.events.publish([{ type: 'VehicleCopyChanged', change: { id, status: decision.next } }]);
        const log = await deps.vehicleLog.write(id, { kind: 'TEST_ONLINE', online, actorName });
        deps.events.publish([{ type: 'VehicleLogWritten', log }]);
        return { kind: 'done', vehicle: updated };
      }
    },
  };
}

export type ManageVehicles = ReturnType<typeof makeManageVehicles>;
