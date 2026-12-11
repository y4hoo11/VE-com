// safety/application/emergencyLatch.ts
// 車両ごとに「いまの異常の原因」を覚えておき、ラッチ（解除が必要な原因）があるか・立て直しの操作を許すかに答える。
// ルールは domain（packages/domain/src/safety/emergency.ts）。覚える場所はポート（今はメモリ）。
// 覚えていないとき（再起動したあとなど）は、車両の記録（最後に「緊急状態を解除」してから届いた異常の code）から読み直す。
// ROS は「見失った」を1回しか送らないので、メモリだけだと再起動後に立て直せなくなるため。
// ほかのコンテキスト（運行管理・遠隔操作・車両の状態監視）は、main/ で渡されたこの口を使う
import {
  EMERGENCY_LOOKBACK_MS,
  WEB_ESTOP_CODE,
  addEmergencyCause,
  allowsRecoveryActions,
  causesAfterRecovered,
  causesAfterRelease,
  hasLatchedCause,
  restoreEmergencyCauses,
} from '@ve-con/domain';
import type { Clock, EmergencyCauseStore, EmergencyHistory } from './ports';

export interface EmergencyLatch {
  /** 車両から緊急停止が届いた（code が無いものは原因不明） */
  record(vehicleId: string, code: unknown): void;
  /** Web から緊急停止を送った（ROS からの WEB_ESTOP を待たずに、すぐラッチ扱いにする） */
  recordWebEstop(vehicleId: string): void;
  /** 車両が異常以外を知らせた：自動で戻る原因は消えたので忘れる。解除の操作が要る原因は、解除されるまで残す（FLEET-003・009） */
  forgetRecovered(vehicleId: string): void;
  /** 緊急解除した：ラッチする原因だけ忘れる（続いている自動で戻る原因は残す） */
  release(vehicleId: string): void;
  /** 解除が必要な原因を覚えているか（メモリだけを見る。運行管理の割り当てが使う） */
  hasLatched(vehicleId: string): boolean;
  /** 異常停止中でも、現在地の設定・手動操縦を送ってよいか（覚えていなければ記録から読み直す） */
  allowsRecovery(vehicleId: string): Promise<boolean>;
}

export function makeEmergencyLatch(deps: { store: EmergencyCauseStore; history: EmergencyHistory; clock: Clock }): EmergencyLatch {
  const { store, history, clock } = deps;

  const restore = async (vehicleId: string) => {
    const since = new Date(clock.now().getTime() - EMERGENCY_LOOKBACK_MS);
    const lastReleaseAt = await history.lastReleaseAt(vehicleId);
    const causes = restoreEmergencyCauses(await history.errorsSince(vehicleId, since), lastReleaseAt);
    if (causes) store.set(vehicleId, causes);
    return causes;
  };

  return {
    record(vehicleId, code) {
      store.set(vehicleId, addEmergencyCause(store.get(vehicleId), code));
    },
    recordWebEstop(vehicleId) {
      store.set(vehicleId, addEmergencyCause(store.get(vehicleId), WEB_ESTOP_CODE));
    },
    forgetRecovered(vehicleId) {
      const rest = causesAfterRecovered(store.get(vehicleId));
      if (rest) store.set(vehicleId, rest);
      else store.delete(vehicleId);
    },
    release(vehicleId) {
      const causes = store.get(vehicleId);
      if (!causes) return;
      const rest = causesAfterRelease(causes);
      if (rest.size) store.set(vehicleId, rest);
      else store.delete(vehicleId);
    },
    hasLatched(vehicleId) {
      return hasLatchedCause(store.get(vehicleId));
    },
    async allowsRecovery(vehicleId) {
      return allowsRecoveryActions(store.get(vehicleId) ?? (await restore(vehicleId)));
    },
  };
}
