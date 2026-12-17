// 手動操縦の速さ（spec/remote-operation/manual-drive.feature の REMOTE-031・071。2026-12-07 に決め、曲がる速さは 2026-12-17 に変えた）
// - 前後の速さは、スライダーで 0.08〜0.34 m/s を 0.01 刻みで選ぶ。選ばなければ 0.08
//   下限 0.08 は、車両がそれより遅い指示を 0.08 m/s に上げるため（edge_ai の robot.yaml の min_speed）
//   上限 0.34 は端末の側だけ。運行管理システム（packages/domain の MAX_LINEAR）と車両は 0.3 m/s で抑える
// - 曲がる速さは選ばせず、前後の速さから決める。0.08 m/s で 0.5 rad/s、0.34 m/s で 1.0 rad/s、その間は比例（#202 の画面に合わせた）
export type DriveKey = 'W' | 'A' | 'S' | 'D';

export const LINEAR_MIN = 0.08;
export const LINEAR_MAX = 0.34;
export const LINEAR_STEP = 0.01;
export const LINEAR_DEFAULT = 0.08;

export const ANGULAR_MIN = 0.5;
export const ANGULAR_MAX = 1.0;

/** 動かす操作を続けている間、速さの指示を送る間隔（0.2 秒） */
export const DRIVE_SEND_MS = 200;

/** 選ぼうとした前後の速さを、0.01 刻みに丸め、選べる幅の端に収める（数でなければ既定の速さ） */
export function clampLinear(v: number): number {
  if (!Number.isFinite(v)) return LINEAR_DEFAULT;
  const stepped = Math.round(v / LINEAR_STEP) * LINEAR_STEP;
  return Number(Math.min(LINEAR_MAX, Math.max(LINEAR_MIN, stepped)).toFixed(2));
}

/** 押しているキーと、選んでいる速さから、送る速さを決める（W 前・S 後ろ・A 左・D 右。左回りが +） */
export function driveVelocity(keys: ReadonlySet<DriveKey>, linear: number, angular: number): { linear: number; angular: number } {
  const dir = (plus: DriveKey, minus: DriveKey) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);
  // -0 を 0 にそろえる
  return { linear: dir('W', 'S') * linear || 0, angular: dir('A', 'D') * angular || 0 };
}

/** 前後の速さから、曲がる速さ（rad/s）を決める。前後の速さが幅の下限なら ANGULAR_MIN、上限なら ANGULAR_MAX、その間は比例（0.01 に丸める） */
export function turnSpeedFor(linear: number): number {
  const ratio = (clampLinear(linear) - LINEAR_MIN) / (LINEAR_MAX - LINEAR_MIN);
  return Number((ANGULAR_MIN + ratio * (ANGULAR_MAX - ANGULAR_MIN)).toFixed(2));
}
