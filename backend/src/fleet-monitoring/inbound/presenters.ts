// fleet-monitoring/inbound/presenters.ts
// 車両の HTTP の応答を作る出し方の関数と、記録の一覧のクエリを読む関数。純粋な関数（docs/architecture.md の 11.3）。
// 出す項目は一つずつ選ぶ（今までの応答と同じ項目）
import type { VehicleLogQuery, VehicleRecord } from '../application/ports';
import type { VehicleRefusal } from '../application/manageVehicles';
import { getStringParam } from '../../shared/httpParams';
import { FLEET_HTTP_ERRORS, VEHICLE_REFUSALS } from '../wording';

/** 車両1台（DB の vehicles の1行と同じ項目） */
export function presentVehicle(v: VehicleRecord) {
  return {
    id: v.id,
    name: v.name,
    status: v.status,
    batteryLevel: v.batteryLevel,
    currentX: v.currentX,
    currentY: v.currentY,
    currentTheta: v.currentTheta,
    currentMapId: v.currentMapId,
    lastHeartbeat: v.lastHeartbeat,
    cameraUrl: v.cameraUrl,
    camera2Url: v.camera2Url,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

export function presentVehicleResult(
  r: { kind: 'refused'; reason: VehicleRefusal } | { kind: 'done'; vehicle: VehicleRecord },
  okStatus: number,
): { status: number; body: unknown } {
  if (r.kind === 'refused') {
    const { status, error } = VEHICLE_REFUSALS[r.reason];
    return { status, body: { error } };
  }
  return { status: okStatus, body: presentVehicle(r.vehicle) };
}

const LEVELS = ['INFO', 'WARN', 'ERROR'];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000; // 1回で返す最大件数（CSV 出力はページを分けて全件取る）

// ISO 形式などの日時を Date にする。空なら undefined、読めなければ null
const getDateParam = (param: unknown): Date | null | undefined => {
  const s = getStringParam(param);
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** GET /api/logs のクエリを読む。読めなければ応答の文 */
export function readLogQuery(query: Record<string, unknown>): VehicleLogQuery | { error: string } {
  const vehicleId = getStringParam(query.vehicleId);
  const levels = (getStringParam(query.level) ?? '')
    .split(',')
    .map((l) => l.trim().toUpperCase())
    .filter(Boolean);
  const from = getDateParam(query.from);
  const to = getDateParam(query.to);
  const q = getStringParam(query.q)?.trim();
  const limitParam = parseInt(getStringParam(query.limit) || '', 10);
  const offsetParam = parseInt(getStringParam(query.offset) || '', 10);

  if (levels.some((l) => !LEVELS.includes(l))) return { error: FLEET_HTTP_ERRORS.invalidLevel };
  if (from === null || to === null) return { error: FLEET_HTTP_ERRORS.invalidDate };

  return {
    vehicleId,
    levels,
    from,
    to,
    q,
    limit: Number.isNaN(limitParam) ? DEFAULT_LIMIT : Math.min(MAX_LIMIT, Math.max(1, limitParam)),
    offset: Number.isNaN(offsetParam) ? 0 : Math.max(0, offsetParam),
  };
}
