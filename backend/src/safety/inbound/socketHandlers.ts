// safety/inbound/socketHandlers.ts
// 画面から受ける安全の命令（Socket.IO）：緊急停止（manual_emergency_stop）と、緊急状態の解除（acknowledge_emergency）。
// 受け取る → ユースケースを呼ぶ → 出し方の関数で返事を作る。判断は持たない。命令の名前と返事の形は前の shared/socketService.ts と同じ
import type { Socket } from 'socket.io';
import type { Ack } from '../../shared/socketServer';
import type { AuthUser } from '../../shared/types/express';
import type { ReleaseEmergency } from '../application/releaseEmergency';
import type { RequestEmergencyStop } from '../application/requestEmergencyStop';
import { presentEmergencyStop, presentRelease } from './presenters';
import type { EstopUndeliveredPayload } from '../../shared/types';
import { ESTOP_FAILED, RELEASE_FAILED, SAFETY_ERRORS } from '../wording';
import { log } from '../log';
import { socketFailure } from '../../shared/outbound/logEntries';

// イベントのデータから車両IDを安全に取り出す（文字で、空でないものだけ）
const getVehicleId = (data: unknown): string | undefined => {
  const id = (data as { vehicleId?: unknown } | null)?.vehicleId;
  return typeof id === 'string' && id ? id : undefined;
};

export function makeSafetySocketHandlers(deps: { emergencyStop: RequestEmergencyStop; release: ReleaseEmergency; undelivered: () => EstopUndeliveredPayload }) {
  return (socket: Socket, user: AuthUser) => {
    // つながった画面に、今、緊急停止が届いていない車両を知らせる（画面の上部の赤い帯。FLEET-036）
    socket.emit('estop:undelivered', deps.undelivered());

    // Web画面からの手動緊急停止指示（安全のため、閲覧者も押せる）
    socket.on('manual_emergency_stop', async (data: unknown, ack?: Ack) => {
      const vehicleId = getVehicleId(data);
      if (!vehicleId) return ack?.({ ok: false, error: SAFETY_ERRORS.NO_VEHICLE_ID });
      try {
        log.error({ event: 'WEB_ESTOP', msg: `画面から ${vehicleId} の緊急停止を受けた`, vehicleId, userId: user.id });
        ack?.(presentEmergencyStop(await deps.emergencyStop({ vehicleId, actorName: user.username })));
      } catch (e) {
        log.error(socketFailure('緊急停止の処理が失敗した', e, user, vehicleId));
        ack?.({ ok: false, error: ESTOP_FAILED });
      }
    });

    // Web画面の「確認」ボタン等による緊急状態の解除（ADMIN と OPERATOR だけ）
    socket.on('acknowledge_emergency', async (data: unknown, ack?: Ack) => {
      try {
        ack?.(presentRelease(await deps.release({ vehicleId: getVehicleId(data), role: user.role, actorName: user.username })));
      } catch (e) {
        log.error(socketFailure('緊急状態の解除が失敗した', e, user, getVehicleId(data)));
        ack?.({ ok: false, error: RELEASE_FAILED });
      }
    });
  };
}
