// remote-operation/inbound/socketHandlers.ts
// 画面から受ける遠隔操作の命令（Socket.IO）：単発の命令（vehicle_command）と、手動操縦（manual_drive_start・manual_drive・manual_drive_end）。
// 画面の接続が切れたら、その画面で操縦していた車両を止める。受け取る → ユースケースを呼ぶ → 出し方の関数で返事を作る。判断は持たない。
// 命令の名前と返事の形は前の shared/socketService.ts と同じ
import type { Socket } from 'socket.io';
import type { Ack } from '../../shared/socketServer';
import type { AuthUser } from '../../shared/types/express';
import type { ManualDrive } from '../application/manualDrive';
import type { SendVehicleCommand } from '../application/sendVehicleCommand';
import { COMMAND_FAILED, DRIVE_FAILED, DRIVE_START_FAILED } from '../wording';
import { presentCommandResult, presentDriveResult } from './presenters';
import { loggerFor, socketFailure } from '../../shared/outbound/logging';

const log = loggerFor('remote-operation');

export function makeRemoteSocketHandlers(deps: { manualDrive: ManualDrive; sendCommand: SendVehicleCommand }) {
  const { manualDrive, sendCommand } = deps;
  return (socket: Socket, user: AuthUser) => {
    const driver = { userId: user.id, username: user.username, role: user.role, screenId: socket.id };

    // 運行操作（一時停止・再開、積み降ろし完了、地点へ移動、ホームへ戻る、現在地の設定）
    // data: { vehicleId, type, target? | x?, y?, theta? }
    socket.on('vehicle_command', async (data: unknown, ack?: Ack) => {
      try {
        ack?.(presentCommandResult(await sendCommand({ role: user.role, actorName: user.username, data })));
      } catch (e) {
        log.error(socketFailure('運行操作の処理が失敗した', e, user));
        ack?.({ ok: false, error: COMMAND_FAILED });
      }
    });

    // 手動操縦（WASD）。「操縦を始める」〜「操縦をやめる」が 1 回の操縦（記録はこの開始と終了だけ）
    socket.on('manual_drive_start', async (data: unknown, ack?: Ack) => {
      try {
        ack?.(presentDriveResult(await manualDrive.begin(driver, data)));
      } catch (e) {
        log.error(socketFailure('手動操縦の開始が失敗した', e, user));
        ack?.({ ok: false, error: DRIVE_START_FAILED });
      }
    });
    socket.on('manual_drive_end', (data: unknown, ack?: Ack) => {
      ack?.(presentDriveResult(manualDrive.finish(socket.id, data)));
    });
    // 押している間、画面から 0.2 秒ごとに速さが届く
    socket.on('manual_drive', async (data: unknown, ack?: Ack) => {
      try {
        ack?.(presentDriveResult(await manualDrive.drive(driver, data)));
      } catch (e) {
        log.error(socketFailure('手動操縦の処理が失敗した', e, user));
        ack?.({ ok: false, error: DRIVE_FAILED });
      }
    });

    socket.on('disconnect', () => {
      manualDrive.stopByScreen(socket.id); // 操縦中に画面が切れたら止める
    });
  };
}
