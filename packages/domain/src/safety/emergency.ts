// safety/emergency.ts
// 緊急停止のラッチと解除のルール（backend の safety/emergencyState.ts から移した。中身は今のまま）。何にも依存しない。
//
// ROS は、自己位置を見失った（LOCALIZATION_LOST）・障害物で進めない（BLOCKED）ときも status を ERROR にする。
// これらは原因が消えれば自動で戻る（docs/agv_protocol.md 2-3 の「ラッチしない」）。
// 見失ったときに一番必要な「現在地の設定（SET_POSE）」と「手動操縦」まで止めてしまわないよう、
// 原因がすべて自動で戻るもののときだけ、ERROR でも送れるようにする。
// 緊急停止（WEB_ESTOP）や、原因が分からない ERROR（原因が付いていない・一覧に無い原因。ESTOP_BUTTON も含む）では送らない。
// 分け方は SAFETY-020（2026-12-03 に決めた）：解除の操作が要るのは、Web からの緊急停止と原因が分からない異常だけ

/**
 * 自動で戻る原因（ラッチしない。SAFETY-020 の 8 つ）。これだけのときは、ERROR でも現在地の設定・手動操縦を許す。
 * 車両が異常以外を知らせたら忘れる（FLEET-003）
 */
export const RECOVERABLE_EMERGENCY_CODES: readonly string[] = [
  'LOCALIZATION_LOST', // 自己位置を見失った
  'BLOCKED', // 障害物で進めない
  'US_STOP', // 超音波のセンサーで止まった
  'COMM_LOST', // 自律走行PC からの走行の指令が途切れた
  'LIDAR_FAIL', // 周りを測るセンサーの故障
  'IMU_FAIL', // 向きを測るセンサーの異常
  'PCA_FAIL', // 車体の出力回路の異常
  'ESP32_LOST', // 車体の制御装置と通信できない
];

/** 原因が無い知らせを表すコード（解除が必要な側に倒す） */
export const UNKNOWN_EMERGENCY_CODE = 'UNKNOWN';

/** Web から緊急停止を送ったときの原因（ROS からの知らせを待たずに、すぐラッチ扱いにする） */
export const WEB_ESTOP_CODE = 'WEB_ESTOP';

/**
 * 「緊急状態を解除」したときの記録の書き出し。記録から「解除済みか」を判断するのに使う
 * （運行管理システムは再起動したあと、画面は異常の原因を集めるとき）。変えると古い記録を読めなくなる
 */
export const RELEASE_LOG_PREFIX = '緊急状態を解除しました';

/** 記録をさかのぼって原因を読み直す時間 [ms]。これより古い記録は使わない（分からなければ「送らない」側に倒す） */
export const EMERGENCY_LOOKBACK_MS = 10 * 60 * 1000;

export const isRecoverableEmergencyCode = (code: string) => RECOVERABLE_EMERGENCY_CODES.includes(code);

/** 届いた code を原因のコードにする（文字でない・空なら原因不明） */
export function emergencyCodeOf(code: unknown): string {
  return typeof code === 'string' && code ? code : UNKNOWN_EMERGENCY_CODE;
}

/** 覚えている原因に、届いた原因を足す（元の集合は変えない） */
export function addEmergencyCause(causes: ReadonlySet<string> | undefined, code: unknown): Set<string> {
  const next = new Set(causes ?? []);
  next.add(emergencyCodeOf(code));
  return next;
}

/**
 * 車両が異常以外を知らせたあとに残す原因（FLEET-003・009）。自動で戻る原因は消えたので忘れ、解除の操作が要る原因は解除されるまで残す。
 * 何も残らなければ null
 */
export function causesAfterRecovered(causes: ReadonlySet<string> | undefined): Set<string> | null {
  const rest = new Set([...(causes ?? [])].filter((c) => !isRecoverableEmergencyCode(c)));
  return rest.size ? rest : null;
}

/**
 * 緊急解除したあとに残す原因。解除の操作で片付くのは「ラッチする」原因だけ。
 * 自己位置の喪失など、まだ続いている自動で戻る原因は残す（消すと立て直しの操作まで断ってしまう）
 */
export function causesAfterRelease(causes: ReadonlySet<string>): Set<string> {
  return new Set([...causes].filter(isRecoverableEmergencyCode));
}

/** 解除が必要な原因（緊急停止・原因不明）があるか */
export function hasLatchedCause(causes: ReadonlySet<string> | undefined): boolean {
  return !!causes && [...causes].some((c) => !isRecoverableEmergencyCode(c));
}

/** ERROR 中でも、現在地の設定・手動操縦を送ってよいか（原因が1つ以上あり、すべて自動で戻るもの） */
export function allowsRecoveryActions(causes: ReadonlySet<string> | null | undefined): boolean {
  return !!causes && causes.size > 0 && [...causes].every(isRecoverableEmergencyCode);
}

/** 記録に残っている異常1件（details の code と時刻） */
export interface EmergencyRecord {
  code: unknown;
  at: Date;
}

/**
 * 覚えていないとき（再起動したあとなど）に、記録から原因を集め直す。
 *   - 解除が必要な原因（緊急停止・原因不明）… 最後の解除より後のものだけ（それより前は解除済み）
 *   - 自動で戻る原因 … 解除の前後にかかわらず数える（解除しても、原因が続いていれば ERROR のまま）
 * 記録は、EMERGENCY_LOOKBACK_MS より新しいものだけを渡す。原因が1つも無ければ null（分からない）
 */
export function restoreEmergencyCauses(records: readonly EmergencyRecord[], lastReleaseAt: Date | null): Set<string> | null {
  const causes = new Set<string>();
  for (const r of records) {
    const code = emergencyCodeOf(r.code);
    const resolved = !isRecoverableEmergencyCode(code) && !!lastReleaseAt && r.at < lastReleaseAt;
    if (!resolved) causes.add(code);
  }
  return causes.size ? causes : null;
}

/** 緊急状態を解除できる役割か（緊急停止は安全のため閲覧者も押せるが、解除は管理者・オペレーターだけ） */
export function canReleaseEmergency(role: string): boolean {
  return role !== 'VIEWER';
}

/** 解除できない理由 */
export type ReleaseRefusal = 'VIEWER_CANNOT_RELEASE' | 'VEHICLE_NOT_FOUND' | 'NOT_IN_EMERGENCY';

/** 車両の状態から、解除してよいか（異常停止中のときだけ） */
export function decideRelease(status: string | null): ReleaseRefusal | null {
  if (status === null) return 'VEHICLE_NOT_FOUND';
  if (status !== 'ERROR') return 'NOT_IN_EMERGENCY';
  return null;
}

/**
 * 解除するとき、先に一時停止を送るか。車両（PC1）は緊急停止の前に受けていた移動を覚えていて、解除すると続きを走り出すため、
 * やりかけの移動があるとき・あるか分からないとき（pendingMove が null）は、安全側で一時停止にする
 */
export function shouldHoldOnRelease(pendingMove: boolean | null): boolean {
  return pendingMove !== false;
}
