// safety/inbound/emergencyReceiver.ts
// 車両からの緊急停止の知らせ（MQTT の agv/{id}/emergency。形は docs/agv_protocol.md 2-3）の受け取り口。
//   {"code":"BLOCKED","reason":"前方障害物で15秒停止中","source":"mission"}
// MQTT の受信（shared/mqttInbox.ts）は、main/server.ts が登録したここを呼ぶだけ。形を確かめてユースケースを呼ぶ。判断は持たない。
// 車両ごとの列には入れない（immediate）：届いたらすぐ、同じ車両の前の分（DB を待つ定期報告など）を待たずにラッチを立てる。
// DB に書く・画面に知らせる順番は前の shared/mqttService.ts と同じ（reportEmergency）。
// その車両の列でまだ始まっていない定期報告は捨てる（緊急停止より前の状態で、異常停止中を上書きしないように。docs/architecture.md の 11.1）
import type { MqttRoute } from '../../shared/mqttInbox';
import type { ReportEmergency } from '../application/reportEmergency';
import { DEFAULT_EMERGENCY_REASON } from '../wording';

export function makeEmergencyReceiver(report: ReportEmergency): MqttRoute {
  return {
    mode: 'immediate',
    discardsQueued: ['telemetry'],
    receive: (vehicleId, message) =>
      report({
        vehicleId,
        // 今のまま：reason が「空でない値」ならそのまま使う
        reason: (message.reason as string) || DEFAULT_EMERGENCY_REASON,
        code: message.code,
        source: typeof message.source === 'string' ? message.source : null,
        raw: message,
      }),
  };
}
