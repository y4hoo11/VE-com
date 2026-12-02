// safety/inbound/emergencyReceiver.ts
// 車両からの緊急停止の知らせ（MQTT の agv/{id}/emergency。形は docs/agv_protocol.md 2-3）の受け取り口。
//   {"code":"BLOCKED","reason":"前方障害物で15秒停止中","source":"mission"}
// MQTT の受信（shared/mqttInbox.ts。車両ごとに1列）は、main/server.ts が登録したここを呼ぶだけ。形を確かめてユースケースを呼ぶ。判断は持たない
import type { MqttReceiver } from '../../shared/mqttInbox';
import type { ReportEmergency } from '../application/reportEmergency';
import { DEFAULT_EMERGENCY_REASON } from '../wording';

export function makeEmergencyReceiver(report: ReportEmergency): MqttReceiver {
  return (vehicleId, message) =>
    report({
      vehicleId,
      // 今のまま：reason が「空でない値」ならそのまま使う
      reason: (message.reason as string) || DEFAULT_EMERGENCY_REASON,
      code: message.code,
      source: typeof message.source === 'string' ? message.source : null,
      raw: message,
    });
}
