// 手動操縦の速さ（spec/remote-operation/manual-drive.feature の REMOTE-031・071。2026-12-07 に決めた）
// - 前後の速さは、スライダーで 0.08〜0.34 m/s を 0.01 刻みで選ぶ。選ばなければ 0.08
//   下限 0.08 は、車両がそれより遅い指示を 0.08 m/s に上げるため（edge_ai の robot.yaml の min_speed）
//   上限 0.34 は端末の側だけ。運行管理システム（packages/domain の MAX_LINEAR）と車両は 0.3 m/s で抑える
// - 曲がる速さは、3段階（0.5・0.8・1.0 rad/s）から、前後の速さとは別に選ぶ。選ばなければ 0.8
export type DriveKey = 'W' | 'A' | 'S' | 'D';

export const LINEAR_MIN = 0.08;
export const LINEAR_MAX = 0.34;
export const LINEAR_STEP = 0.01;
export const LINEAR_DEFAULT = 0.08;
/** 運行管理システムと車両が抑える前後の速さの上限（これより速く選んでも、この速さで走る） */
export const LINEAR_CAP = 0.3;

export const TURN_SPEEDS = [
  { label: '低速', angular: 0.5 },
  { label: '標準', angular: 0.8 },
  { label: '最大', angular: 1.0 },
] as const;
export const TURN_DEFAULT = 1; // 標準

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
