// map/outbound/socketMapAdminNotices.ts
// 地図の管理者への知らせ（MapAdminNotices）の Socket.IO での実装。ログインしている管理者のベルにだけ出す（残さない。MAP-032）。
// 種類は、開発者向けの記録の重さ（MAP_READ_FAILED は error）にそろえて「異常」にする
import { oneTimeKey, sendNotice } from '../../shared/outbound/socketNotices';
import type { MapAdminNotices } from '../application/ports';
import { ACTIVE_MAP_NOT_SENT } from '../wording';

export const socketMapAdminNotices: MapAdminNotices = {
  activeMapNotSent() {
    sendNotice(['ADMIN'], { key: oneTimeKey('ACTIVE_MAP_NOT_SENT'), level: 'ERROR', text: ACTIVE_MAP_NOT_SENT, vehicleId: null, always: false });
  },
};
