// remote-operation/outbound/socketRemoteNotices.ts
// 遠隔操作の知らせ（RemoteNotices）の Socket.IO での実装。ログインしているオペレーターと管理者のベルにだけ、「警告」として出す
// （各自の通知の設定で警告を切っていれば出ない。残さない。REMOTE-072。2026-12-19 に人間が決めた）
import { oneTimeKey, sendNotice } from '../../shared/outbound/socketNotices';
import type { RemoteNotices } from '../application/ports';
import { pauseTooLongText } from '../wording';

export const socketRemoteNotices: RemoteNotices = {
  pauseTooLong(vehicleId, vehicleName) {
    sendNotice(['OPERATOR', 'ADMIN'], { key: oneTimeKey('PAUSE_TOO_LONG', vehicleId), level: 'WARN', text: pauseTooLongText(vehicleName), vehicleId, always: false });
  },
};
