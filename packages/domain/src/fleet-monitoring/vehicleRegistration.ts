// fleet-monitoring/vehicleRegistration.ts
// 車両の登録・編集で受け付ける値のルール（backend の fleet-monitoring/agvController.ts から移した。今のまま）。何にも依存しない。
// 理由はコードで返す（文は backend の fleet-monitoring/wording.ts）

/** 車両 ID の形。MQTT のトピック agv/{ID}/… に使う */
export const VEHICLE_ID_PATTERN = /^AGV-\d{2}$/;
export const VEHICLE_NAME_MAX = 50;
export const CAMERA_URL_MAX = 300;

/** 送られた ID を、登録する形にそろえる（前後の空白を取り、大文字に）。文字でなければ空 */
export function normalizeVehicleId(id: unknown): string {
  return typeof id === 'string' ? id.trim().toUpperCase() : '';
}

export function isValidVehicleId(id: string): boolean {
  return VEHICLE_ID_PATTERN.test(id);
}

/** 表示名（前後の空白を取る）。空・長すぎ・文字でなければ null */
export function readVehicleName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const t = name.trim();
  return t && t.length <= VEHICLE_NAME_MAX ? t : null;
}

/**
 * カメラ映像の URL。undefined = 送られていない（変えない）、null = 空欄にする、文字列 = その URL、false = 形が正しくない
 */
export function readCameraUrl(u: unknown): string | null | undefined | false {
  if (u === undefined) return undefined;
  if (u === null) return null;
  if (typeof u !== 'string') return false;
  const t = u.trim();
  if (!t) return null;
  return t.length <= CAMERA_URL_MAX && /^https?:\/\/\S+$/i.test(t) ? t : false;
}

export type VehicleInputRefusal = 'INVALID_ID' | 'INVALID_NAME' | 'INVALID_CAMERA_URL';

export interface VehicleInput {
  name: string;
  cameraUrl: string | null | undefined;
  camera2Url: string | null | undefined;
}

/** 表示名とカメラの URL を確かめる（登録と編集で同じ） */
export function readVehicleInput(body: { name?: unknown; cameraUrl?: unknown; camera2Url?: unknown }): VehicleInput | { refusal: VehicleInputRefusal } {
  const name = readVehicleName(body.name);
  if (!name) return { refusal: 'INVALID_NAME' };
  const cameraUrl = readCameraUrl(body.cameraUrl);
  const camera2Url = readCameraUrl(body.camera2Url);
  if (cameraUrl === false || camera2Url === false) return { refusal: 'INVALID_CAMERA_URL' };
  return { name, cameraUrl, camera2Url };
}
