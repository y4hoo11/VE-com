// remote-operation/application/manualDrive.ts
// 画面からの手動操縦（WASD）。ルール（占有・速さの上限・タイムアウト）は domain（packages/domain/src/remote-operation/manualDrive.ts）。
//
// 「操縦を始める」から「操縦をやめる」までを 1 回の操縦として扱い、記録はその開始と終了だけ残す（キーを押す・離すたびには残さない）。
// 操縦中は、ほかの画面はその車両を操縦できない。
//   begin  … 「操縦を始める」を押した
//   drive  … キーを押している間、画面から 0.2 秒ごとに速さが届く。離すと 0 が 1 回届く
//   finish … 「操縦をやめる」を押した・ページを離れた
//   vehicleChanged … 車両の状態が変わった。操縦中の車両が通信断・解除の要る異常停止中になったら、次の速さを待たずに終える（REMOTE-064）
// 車両には {"action":"MANUAL_DRIVE","linear":m/s,"angular":rad/s} を送る（出口。docs/agv_protocol.md 2-1）
// 操縦が終わったら ManualDriveEnded を publish する（運行管理が自動割り当てをやり直す）
import {
  MAX_ANGULAR,
  MAX_LINEAR,
  clampSpeed,
  decideDrive,
  decideDriveByVehicleState,
  decideDriveTimeout,
  occupiedBy,
  type DriveRefusal,
  type DriveSession,
} from '@ve-con/domain';
import type { RemoteOperationEventPublisher } from './events';
import type { Clock, DriveEndReason, DriveSessionStore, EmergencyRecovery, PendingMoves, RemoteCommands, RemoteVehicleLog, RemoteVehicles } from './ports';

/** 操縦する人 */
export interface Driver {
  userId: string;
  username: string;
  role: string;
  /** 操縦している画面（Socket.IO の接続） */
  screenId: string;
}

export type DriveResult = { ok: true } | { ok: false; refusal: DriveRefusal } | { ok: false; notDelivered: true };

const readVehicleId = (data: unknown) => {
  const id = (data as { vehicleId?: unknown } | null)?.vehicleId;
  return typeof id === 'string' ? id : '';
};

export function makeManualDrive(deps: {
  sessions: DriveSessionStore;
  vehicles: RemoteVehicles;
  emergency: EmergencyRecovery;
  moves: PendingMoves;
  commands: RemoteCommands;
  vehicleLog: RemoteVehicleLog;
  events: RemoteOperationEventPublisher;
  clock: Clock;
}) {
  const { sessions, commands, clock } = deps;
  const now = () => clock.now().getTime();

  const vehicleFacts = async (vehicleId: string) => ({
    status: await deps.vehicles.findStatus(vehicleId),
    recoverable: () => deps.emergency.allowsRecovery(vehicleId),
    latched: () => deps.emergency.hasLatched(vehicleId),
    activeTasks: () => deps.vehicles.countActiveTasks(vehicleId),
    pendingMove: () => deps.moves.pendingMove(vehicleId),
  });

  // 操縦を始めて（続けて）よいか（だめなら理由）
  const whyNot = (driver: Driver, vehicleId: string) =>
    decideDrive({ role: driver.role, vehicleId, screenId: driver.screenId, current: sessions.get(vehicleId) }, () => vehicleFacts(vehicleId));

  const open = async (driver: Driver, vehicleId: string): Promise<DriveSession> => {
    const s: DriveSession = { vehicleId, userId: driver.userId, username: driver.username, screenId: driver.screenId, lastAt: now(), moving: false };
    sessions.set(s);
    await deps.vehicleLog.record(vehicleId, { kind: 'DRIVE_STARTED', actorName: driver.username });
    return s;
  };

  // 車両を止めて、操縦を終わりにする（記録は待たない）
  const close = (s: DriveSession, reason: DriveEndReason | null) => {
    sessions.delete(s.vehicleId);
    commands.manualDrive(s.vehicleId, 0, 0);
    deps.vehicleLog.record(s.vehicleId, { kind: 'DRIVE_ENDED', actorName: s.username, reason }).catch(() => {});
    deps.events.publish([{ type: 'ManualDriveEnded', vehicleId: s.vehicleId }]);
  };

  return {
    /** その車両が手動操縦中か（操縦を始めてから、やめるまで） */
    isDriving: (vehicleId: string) => sessions.get(vehicleId) !== undefined,

    /** その利用者が、どれかの車両を手動操縦中か（操縦中は、別の端末からのログインを断るため） */
    isUserDriving: (userId: string) => sessions.all().some((s) => s.userId === userId),

    /** 「操縦を始める」を押した */
    async begin(driver: Driver, data: unknown): Promise<DriveResult> {
      const vehicleId = readVehicleId(data);
      const refusal = await whyNot(driver, vehicleId);
      if (refusal) return { ok: false, refusal };
      if (!sessions.get(vehicleId)) await open(driver, vehicleId);
      return { ok: true };
    },

    /** 「操縦をやめる」を押した・ページを離れた（ほかの画面の操縦は止めない） */
    finish(screenId: string, data: unknown): DriveResult {
      const s = sessions.get(readVehicleId(data));
      if (s && s.screenId === screenId) close(s, null);
      return { ok: true };
    },

    /** 画面から届いた速さを車両に送る。押していないときは linear・angular とも 0 が届く */
    async drive(driver: Driver, data: unknown): Promise<DriveResult> {
      const d = (data ?? {}) as { linear?: unknown; angular?: unknown };
      const vehicleId = readVehicleId(data);
      const linear = Number(d.linear);
      const angular = Number(d.angular);
      if (!vehicleId) return { ok: false, refusal: { code: 'NO_VEHICLE_ID' } };
      if (!Number.isFinite(linear) || !Number.isFinite(angular)) return { ok: false, refusal: { code: 'INVALID_SPEED' } };

      const occupied = occupiedBy(sessions.get(vehicleId), driver.screenId);
      if (occupied) return { ok: false, refusal: occupied };

      const lin = clampSpeed(linear, MAX_LINEAR);
      const ang = clampSpeed(angular, MAX_ANGULAR);

      // 止める指示（キーを離した）は、車両の状態にかかわらず必ず送る。操縦は続いている
      if (lin === 0 && ang === 0) {
        commands.manualDrive(vehicleId, 0, 0);
        const current = sessions.get(vehicleId);
        if (current) sessions.set({ ...current, moving: false, lastAt: now() });
        return { ok: true };
      }

      const refusal = await whyNot(driver, vehicleId);
      if (refusal) {
        const current = sessions.get(vehicleId);
        if (current) close(current, { code: 'REFUSED', refusal });
        return { ok: false, refusal };
      }

      // 「操縦を始める」を経ずに届いたとき（操作がなくて一度終わったあとなど）は、ここで始める
      const current = sessions.get(vehicleId) ?? (await open(driver, vehicleId));
      // 始めた記録を書いている間に、緊急停止・画面の切断などで操縦が終わっていたら、登録し直さず、速さも送らない
      // （終わらせたときに止める指示は送ってある。終わったことは別に知らせている）
      if (sessions.get(vehicleId) !== current) return { ok: true };
      sessions.set({ ...current, moving: true, lastAt: now() });
      commands.manualDrive(vehicleId, lin, ang);

      if (!commands.isConnected()) return { ok: false, notDelivered: true };
      return { ok: true };
    },

    /** 緊急停止で、その車両の操縦を打ち切る */
    stopForEmergency(vehicleId: string) {
      const s = sessions.get(vehicleId);
      if (s) close(s, { code: 'EMERGENCY_STOP' });
    },

    /**
     * 車両の状態が変わった（車両の状態監視・安全の知らせ）。操縦中の車両が通信断・解除の要る異常停止中になったら、
     * 次の速さの指示を待たずに、車両を止めて操縦を終え、理由を記録する（REMOTE-064）
     */
    async vehicleChanged(vehicleId: string) {
      const checked = sessions.get(vehicleId);
      if (!checked) return;
      const refusal = await decideDriveByVehicleState(await vehicleFacts(vehicleId));
      if (!refusal) return;
      // 読んでいる間に、やめる・緊急停止などで終わっていたら、何もしない（ほかの画面が始め直した操縦も終えない）
      const current = sessions.get(vehicleId);
      if (current && current.screenId === checked.screenId) close(current, { code: 'REFUSED', refusal });
    },

    /** 画面の接続が切れたら、その画面で操縦していた車両を止める */
    stopByScreen(screenId: string) {
      for (const s of sessions.all()) {
        if (s.screenId === screenId) close(s, { code: 'SCREEN_DISCONNECTED' });
      }
    },

    /** 見回り（0.2 秒ごと）。途切れた操縦を止め、操作の無い操縦を終わりにする */
    checkTimeouts() {
      const t = now();
      for (const s of sessions.all()) {
        const timeout = decideDriveTimeout(s, t);
        if (timeout === 'STOP_MOVING') {
          // 動いている最中に指示が途切れた：車両は止めるが、操縦は続いている（記録は残さない）
          sessions.set({ ...s, moving: false });
          commands.manualDrive(s.vehicleId, 0, 0);
        } else if (timeout === 'END_SESSION') {
          close(s, { code: 'IDLE_TIMEOUT' });
        }
      }
    },
  };
}

export type ManualDrive = ReturnType<typeof makeManualDrive>;
