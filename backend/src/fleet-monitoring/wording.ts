// fleet-monitoring/wording.ts
// 【仮置き】車両の状態監視の言葉の表。domain と application はコードで返し、ここで今までと同じ日本語の文にする（記録・HTTP の応答）。
// frontend で文にする形へ移すのは、応答と DB の形が変わるので別の PR（docs/architecture.md の 11章・12.3。dispatch/wording.ts と同じ）
import type { FleetLogEvent } from './application/ports';
import type { VehicleRefusal } from './application/manageVehicles';
import { VEHICLE_NAME_MAX } from '@ve-con/domain';

export function fleetLogEntry(event: FleetLogEvent): { level: 'INFO' | 'WARN' | 'ERROR'; message: string; details?: Record<string, unknown> } {
  switch (event.kind) {
    case 'BACK_ONLINE':
      return { level: 'INFO', message: '通信が戻ったため、オンラインに戻しました' };
    case 'PC1_DISCONNECTED':
      return { level: 'WARN', message: 'PC1 との接続が切れたため、オフラインにしました' };
    case 'HEARTBEAT_LOST':
      return { level: 'WARN', message: `通信が${event.afterMs / 1000}秒以上届かないため、オフラインにしました` };
    case 'MAP_SWITCH':
      return { level: event.level, message: `地図: ${event.reason ?? `地図 ${event.mapId ?? ''}: ${event.state}`}`, details: event.details };
    case 'TEST_ONLINE':
      return { level: 'INFO', message: `【テスト】手動で${event.online ? 'オンライン' : 'オフライン'}にしました（操作: ${event.actorName}）` };
  }
}

/** 断ったときの HTTP の応答（状態コードと文）。INVALID_NAME・INVALID_CAMERA_URL の文は、画面（frontend の fleet-monitoring/vehicleInput.ts）にも写してある。変えるときは一緒に変える */
export const VEHICLE_REFUSALS: Record<VehicleRefusal, { status: number; error: string }> = {
  INVALID_ID: { status: 400, error: '車両IDは「AGV-数字2桁」の形にしてください（例: AGV-05）' },
  INVALID_NAME: { status: 400, error: `表示名は1〜${VEHICLE_NAME_MAX}文字で入力してください` },
  INVALID_CAMERA_URL: { status: 400, error: 'カメラの URL は http:// か https:// で始まる形にしてください' },
  ALREADY_EXISTS: { status: 409, error: 'その車両IDはすでに登録されています' },
  VEHICLE_NOT_FOUND: { status: 404, error: '車両が見つかりません' },
  HAS_ACTIVE_TASKS: { status: 409, error: '割り当て済み・実行中のタスクがあるため削除できません。先にタスクを中止してください' },
  IN_EMERGENCY: { status: 409, error: '異常中の車両は切り替えられません。先に緊急状態を解除してください' },
};

export const FLEET_HTTP_ERRORS = {
  invalidId: '無効な車両IDです',
  notFound: '車両が見つかりません',
  invalidOnline: 'online は true / false で指定してください',
  listFailed: '車両一覧の取得に失敗しました',
  detailFailed: '車両詳細の取得に失敗しました',
  createFailed: '車両の登録に失敗しました',
  updateFailed: '車両の更新に失敗しました',
  deleteFailed: '車両の削除に失敗しました',
  testOnlineFailed: 'オンライン・オフラインの切り替えに失敗しました',
  invalidLevel: 'level は INFO / WARN / ERROR のいずれかです',
  invalidDate: 'from / to の日時が読めません',
  logsFailed: 'ログの取得に失敗しました',
};
