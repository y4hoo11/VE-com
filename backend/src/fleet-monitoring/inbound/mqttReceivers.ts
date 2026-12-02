// fleet-monitoring/inbound/mqttReceivers.ts
// 車両からの MQTT のメッセージの受け取り口（形は docs/agv_protocol.md 2-2・2-5〜2-8）。前は shared/mqttService.ts にあった。
// MQTT の受信（shared/mqttInbox.ts）は、main/server.ts が登録したここを呼ぶだけ。形を確かめてユースケースを呼ぶ。判断は持たない。
// 渡し方（docs/architecture.md の 11.1）：定期報告は、届いたその場でメモリだけ触り（arrived）、DB は車両ごとの列で最新の1件だけ（latest）。
// 経路・障害物の距離は DB を使わないので列に入れない（immediate）。接続状態・地図の切り替えの結果は列で届いた順に（serial）
import type { MqttRoute } from '../../shared/mqttInbox';
import type { FleetEventPublisher } from '../application/events';
import type { ReceiveTelemetry } from '../application/receiveTelemetry';
import type { ReportMapSwitch } from '../application/reportMapSwitch';
import type { VehicleDisconnected } from '../application/vehicleDisconnected';

// 障害物までの距離 [m]。数でないもの（未接続・点なし）は null にする
const dist = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);

// telemetry の追加項目のうち、画面にそのまま流すもの（型が合うものだけ通す）
const NUM_KEYS = ['speed', 'locQuality', 'piTemp', 'lidarHz', 'vbat'] as const;
const STR_KEYS = ['phase', 'goal', 'taskId', 'mode', 'note'] as const;

export function pickTelemetryExtra(m: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const k of NUM_KEYS) if (typeof m[k] === 'number') out[k] = m[k];
  // ROS は「無し」を null で送る（タスクが終わったときの goal・phase・taskId など）。
  // 捨てると前の値が画面に残り続けるので、空文字にして「消す」と伝える
  for (const k of STR_KEYS) {
    if (typeof m[k] === 'string') out[k] = m[k];
    else if (m[k] === null) out[k] = '';
  }
  if (typeof m.esp32 === 'boolean') out.esp32 = m.esp32;
  if (typeof m.paused === 'boolean') out.paused = m.paused;
  // 障害物までの距離（8 方向の LiDAR と、前の超音波）
  if (Array.isArray(m.scan8) && m.scan8.length === 8) out.scan8 = m.scan8.map(dist);
  if ('usFront' in m) out.usFront = dist(m.usFront);
  return Object.keys(out).length ? out : undefined;
}

// agv/{id}/path の points（[[x,y],...]）を画面の形にする。おかしな値は捨てる
export function readPath(m: Record<string, unknown>) {
  const points = Array.isArray(m.points)
    ? m.points
        .filter((p): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([x, y]) => ({ x, y }))
    : [];
  const g = m.goal as { x?: unknown; y?: unknown } | undefined;
  const goal = g && typeof g.x === 'number' && typeof g.y === 'number' ? { x: g.x, y: g.y } : null;
  return { points, goal };
}

// agv/{id}/clearance（scan8・usFront [m]）を画面の形にする。scan8 が 8 個でなければ捨てる（null を返す）
export function readClearance(m: Record<string, unknown>): { scan8: (number | null)[]; usFront?: number | null } | null {
  if (!Array.isArray(m.scan8) || m.scan8.length !== 8) return null;
  const out: { scan8: (number | null)[]; usFront?: number | null } = { scan8: m.scan8.map(dist) };
  if ('usFront' in m) out.usFront = dist(m.usFront);
  return out;
}

export function makeFleetMqttReceivers(deps: {
  telemetry: ReceiveTelemetry;
  disconnected: VehicleDisconnected;
  mapSwitch: ReportMapSwitch;
  events: FleetEventPublisher;
}): Record<'telemetry' | 'path' | 'online' | 'clearance' | 'map', MqttRoute> {
  return {
    // 定期報告（2-2）。PC1 の分には taskId・goal・queued が入っている（ラズパイの分には無い）
    telemetry: {
      mode: 'latest',
      onArrival: (vehicleId, message) => deps.telemetry.arrived(vehicleId, message),
      receive: (vehicleId, message) => deps.telemetry.write({ vehicleId, message, telemetry: pickTelemetryExtra(message) }),
    },
    // Nav2 が計画した経路（2-5）。DB には保存せず、画面に流すだけ
    path: {
      mode: 'immediate',
      receive: async (vehicleId, message) => {
        deps.events.publish([{ type: 'VehiclePathReported', vehicleId, ...readPath(message) }]);
      },
    },
    // PC1 の接続状態（2-6）。切れたとき（遺言）は、5秒待たずにすぐ通信断にする。つながったときは何もしない（定期報告が届いた時点で戻る）
    online: {
      receive: async (vehicleId, message) => {
        if (message.online !== false) return;
        await deps.disconnected(vehicleId);
      },
    },
    // LiDAR で見えている物の 8 方向の距離（2-7）。DB には保存せず、画面に流すだけ（5Hz）
    clearance: {
      mode: 'immediate',
      receive: async (vehicleId, message) => {
        const c = readClearance(message);
        if (c) deps.events.publish([{ type: 'VehicleClearanceReported', vehicleId, ...c }]);
      },
    },
    // 地図の切り替えの結果（2-8）
    map: { receive: (vehicleId, message) => deps.mapSwitch({ vehicleId, message }) },
  };
}
