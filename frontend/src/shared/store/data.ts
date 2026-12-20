// 画面で使うデータの形と、地図・地点・表示名の定義。
// 型・状態名は backend/prisma/schema.prisma と docs/agv_protocol.md に合わせてある。
// バックエンドから届くデータは store.ts でこの形に変換する。

import { changeRank, parseKeepout, SETTING_ITEMS as DOMAIN_SETTING_ITEMS, SETTING_KEYS, type KeepoutRect, type SettingKey } from '@ve-con/domain';
import { MAP_IDS } from './map';

export type VStatus = 'IDLE' | 'RUNNING' | 'CHARGING' | 'ERROR' | 'OFFLINE';
export type TStatus = 'PENDING' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
export type Level = 'INFO' | 'WARN' | 'ERROR';
// ログの重さの呼び名（ログの札・絞り込み、設定 → 表示の「受け取る通知」で使う）
export const LEVEL_JA: Record<Level, string> = { INFO: 'お知らせ', WARN: '警告', ERROR: '異常' };
export type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER';
export type Phase = 'TO_START' | 'LOADING' | 'TO_TARGET' | 'UNLOADING';

export interface Pt {
  x: number;
  y: number;
}

export interface Waypoint {
  name: string;
  label: string;
  x: number;
  y: number;
  /** 向き [度]。地点のファイルに無ければ 0 */
  thetaDeg?: number;
  aliases: string[];
  charger?: boolean;
}

export interface VErr {
  code: string;
  reason: string;
  latched: boolean; // true = 解除の操作が必要（原因のどれか1つでも）
  lost: boolean; // true = 原因に自己位置の喪失がある（解除が要る原因が無くなれば、現在地を設定できる）
  source: string;
  at: number;
  clearAt?: number; // モック用: この時刻に自動で戻る
}

export interface Vehicle {
  id: string;
  name: string;
  x: number;
  y: number;
  theta: number;
  status: VStatus;
  battery: number | null;
  // ↓ ROS の telemetry に入っていれば表示する（無ければ null で「—」表示）
  speed: number | null;
  loc: number | null; // 自己位置推定の確かさ 0〜1
  piTemp: number | null;
  esp32: boolean | null;
  lidarHz: number | null;
  vbat: number | null;
  // 障害物までの距離 [m]。scan8 は LiDAR の 8 方向 [前, 左前, 左, 左後, 後, 右後, 右, 右前]（null = その方向に点なし）、
  // usFront は前の超音波（null = 未接続・範囲外）。sensorAt は最後に届いた時刻（古ければ「データなし」にする）
  scan8: (number | null)[] | null;
  usFront: number | null;
  sensorAt: number;
  online: boolean;
  mapId: string | null; // 車両が使っている地図（telemetry の mapId）
  paused: boolean;
  wait: number; // 荷積み・荷降ろしの残り秒
  taskId: string | null;
  phase: Phase | null;
  route: Pt[];
  routeTotal: number;
  goal: string | null;
  mode: 'IDLE' | 'TASK' | 'GOTO';
  rosMode: string | null; // PC1 がいま何をしているか（telemetry の mode。NAV・WAIT・HOLD など）
  note: string | null; // rosMode の補足（HOLD の理由など。telemetry の note）
  err: VErr | null;
  prevStatus: VStatus;
  camera: string; // Pi カメラの映像 URL（空 = 未登録）
  camera2: string; // USB カメラの映像 URL（空 = 未登録）
  lastHb: number;
}

export interface Hist {
  at: number;
  status: TStatus;
  note: string;
}

export interface Task {
  id: string;
  no: string; // 画面に出す短い番号（id の先頭8文字）
  title: string;
  start: string;
  target: string;
  priority: number;
  status: TStatus;
  vehicleId: string | null;
  createdBy: string;
  createdAt: number;
  scheduledAt: number | null;
  autoAssign: boolean; // false = 自動割り当ての対象にしない（人が割り当てる）
  autoNote: string | null; // 割り当て待ちのとき、自動割り当てがまだ割り当てていない理由
  startedAt: number | null;
  completedAt: number | null;
  progress: number | null; // ROS から進捗が届いたときだけ入る
  history: Hist[];
  historyLoaded: boolean; // 状態の変化の履歴を取得済みか
}

export interface Log {
  id: number;
  at: number;
  vid: string | null;
  level: Level;
  message: string;
  details?: Record<string, unknown>;
}

export interface Note {
  id: number;
  vid: string;
  text: string;
  at: number;
  read: boolean;
  level: Level; // 通知の種類（INFO = お知らせ / WARN = 警告 / ERROR = 異常）。設定 → 表示の「受け取る通知」で絞る
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  created: string;
}

// ---------------------------------------------------------------
// 地図・地点は map.ts（ROS 側の地図と、地図ごとの地点のファイルを読み込む）。ここからも使えるように出しておく
// ---------------------------------------------------------------
export { countOpenTasksAt, isFree, MAP_IDS, planRoute, scan8At, WAYPOINTS, wpByName } from './map';

export const pathLen = (pts: Pt[]) =>
  pts.slice(1).reduce((s, b, i) => s + Math.hypot(b.x - pts[i].x, b.y - pts[i].y), 0);

// ---------------------------------------------------------------
// 表示名
// ---------------------------------------------------------------
export const ST: Record<VStatus, string> = {
  RUNNING: '作業中',
  IDLE: '待機中',
  CHARGING: '充電場所で待機',
  ERROR: '異常停止中',
  OFFLINE: '通信断',
};
export const TS: Record<TStatus, string> = {
  PENDING: '割り当て待ち',
  ASSIGNED: '割り当て済み',
  IN_PROGRESS: '実行中',
  COMPLETED: '完了',
  CANCELLED: '取り消し済み',
  FAILED: '失敗',
};
// PC1 がいま何をしているか（telemetry の mode。docs/agv_protocol.md 2-2）
// tone: info = ふつう、warn = 止まっていて人が気にした方がよい
export const ROS_MODE: Record<string, { label: string; tone: 'info' | 'warn' }> = {
  NAV: { label: '移動中', tone: 'info' },
  WAIT: { label: '荷積み・荷降ろしの待ち', tone: 'info' },
  MANUAL: { label: '手動操縦中', tone: 'info' },
  PAUSED: { label: '一時停止中', tone: 'warn' },
  HOLD: { label: '止まっています', tone: 'warn' },
  RETRY_WAIT: { label: '経路のやり直し待ち', tone: 'warn' },
};

/** 画面に出す「いまの動作」。何もしていない（IDLE・OFFLINE・未受信）ときは null */
export function rosModeText(v: Pick<Vehicle, 'rosMode' | 'note' | 'online'>) {
  if (!v.online || !v.rosMode || v.rosMode === 'IDLE' || v.rosMode === 'OFFLINE') return null;
  const m = ROS_MODE[v.rosMode] ?? { label: v.rosMode, tone: 'info' as const };
  return { label: m.label, note: v.note || '', tone: m.tone };
}

export const PHASE: Record<Phase, string> = {
  TO_START: '出発地へ移動中',
  LOADING: '荷積み中',
  TO_TARGET: '目的地へ移動中',
  UNLOADING: '荷降ろし中',
};
export const ERR: Record<string, string> = {
  WEB_ESTOP: 'Webの緊急停止',
  ESTOP_BUTTON: '車体の非常停止ボタン',
  US_STOP: '超音波で至近距離',
  BLOCKED: '障害物で停止',
  COMM_LOST: '自律走行PCからの走行の指令が途切れた',
  ESP32_LOST: 'ESP32と通信できない',
  LIDAR_FAIL: 'LiDAR故障・未接続',
  LOCALIZATION_LOST: '自己位置が不明',
  PCA_FAIL: 'PWM基板の異常',
  IMU_FAIL: 'ジャイロの異常',
  UNKNOWN: '異常',
};

export const COL: Record<VStatus, string> = {
  RUNNING: '#2563eb',
  IDLE: '#16a34a',
  CHARGING: '#0891b2',
  ERROR: '#dc2626',
  OFFLINE: '#9ca3af',
};
export const PAUSED_COL = '#d97706';

// ---------------------------------------------------------------
// 設定変更の申請（setting_classification.xlsx の「設定項目の分類」「ランク定義」）
// 項目・ラベル・危険度・既定値・数の範囲は、運行管理システムと同じ表（packages/domain の SETTING_ITEMS）から作る（SETTINGS-065）。
// ここに書くのは、画面だけが使うこと（影響の範囲・単位・刻み・入力のしかた・入力欄の例）だけ。値の確かめは settingValue.ts
// ---------------------------------------------------------------
export type Rank = 1 | 2 | 3;
export type SettingItem = { key: SettingKey; label: string; rank: Rank; scope: string; def: string } & (
  | { type: 'number'; unit: string; deltaUnit?: string; min: number; max: number; digits?: number; step: number; hardLimit?: boolean }
  | { type: 'text'; placeholder: string }
  | { type: 'select'; options: string[] }
  | { type: 'keepout' }
);

type ScreenPart = { scope: string } & (
  | { type: 'number'; unit: string; deltaUnit?: string; step: number; hardLimit?: boolean }
  | { type: 'text'; placeholder: string }
  | { type: 'select'; options: string[] }
  // 使用する地図の上で四角を描いて選ぶ（features/settings/KeepoutInput.tsx。SETTINGS-113・114）
  | { type: 'keepout' }
);

const SCREEN_PARTS: Record<SettingKey, ScreenPart> = {
  logRetention: { scope: '全社', type: 'number', unit: '日', step: 1 },
  // 変えた値は次にログインしたときから効く（SETTINGS-104）
  loginHours: { scope: '全社', type: 'number', unit: '時間', step: 1 },
  battWarn: { scope: '全車両', type: 'number', unit: '%', deltaUnit: 'ポイント', step: 1 },
  battMin: { scope: '全車両', type: 'number', unit: '%', deltaUnit: 'ポイント', step: 1 },
  hours: { scope: '全車両', type: 'text', placeholder: '例：08:00〜18:00' },
  // m/s。車両の自律走行の速さにそろえた（spec/settings/setting-values.feature の冒頭。前は km/h）
  maxSpeed: { scope: '全車両', type: 'number', unit: 'm/s', step: 0.01, hardLimit: true },
  obstacle: { scope: '全車両', type: 'number', unit: 'm', step: 0.05 },
  keepout: { scope: '全車両', type: 'keepout' },
  // 変更が適用されると全車両の地図が切り替わる（走行中の車両は止まってから。docs/agv_protocol.md 2-8）
  map: { scope: '全車両', type: 'select', options: MAP_IDS },
  autoDispatch: { scope: '全車両', type: 'select', options: ['OFF', 'ON'] },
};

export const SETTING_ITEMS: SettingItem[] = SETTING_KEYS.map((key): SettingItem => {
  const d = DOMAIN_SETTING_ITEMS[key];
  const base = { key, label: d.label, rank: d.rank, def: d.def };
  const ui = SCREEN_PARTS[key];
  if (ui.type !== 'number') return { ...base, ...ui };
  const num = 'num' in d ? d.num : undefined;
  if (!num) throw new Error(`設定「${d.label}」は数の項目なのに、範囲がありません`);
  return { ...base, ...ui, min: num.min, max: num.max, ...('digits' in num ? { digits: num.digits } : {}) };
});
export const settingItem = (key: string) => SETTING_ITEMS.find((i) => i.key === key);
export const fmtSetting = (key: string, v: string | null | undefined) => {
  const i = settingItem(key);
  return v == null ? '—' : i?.type === 'number' ? `${v} ${i.unit}` : i?.type === 'keepout' ? fmtKeepout(v) : v;
};

/** 立入禁止エリアの四角1つを文にする（例：x 2〜4・y 0〜1） */
export const fmtRect = (r: KeepoutRect) => `x ${r.x1}〜${r.x2}・y ${r.y1}〜${r.y2}`;

/** 立入禁止エリアの値を文にする（例：warehouse_a：x 2〜4・y 0〜1、x 5〜6・y 0〜1）。前の作りの自由文は、そのまま示す */
export function fmtKeepout(v: string): string {
  const areas = parseKeepout(v);
  if (!areas) return v;
  const maps = Object.entries(areas).filter(([, rects]) => rects.length);
  return maps.length ? maps.map(([mapId, rects]) => `${mapId}：${rects.map(fmtRect).join('、')}`).join(' ／ ') : '未設定';
}

/**
 * その変更の危険度（運行管理システムと同じ changeRank。SETTINGS-065）。立入禁止エリアは中身で決まり、足すだけなら L2、消すものがあれば L3（SETTINGS-113・114）。
 * まだ何も入れていないときは、その項目のいちばん低い危険度（立入禁止エリアは L2）
 */
export function rankOf(item: SettingItem, cur: string, value: string): Rank {
  const v = value.trim();
  if (!v) return lowestRank(item);
  return changeRank(item.key, cur, v);
}

/** 項目のいちばん低い危険度（立入禁止エリアは足すだけなら L2 なので、管理者は直接の変更ができる。SETTINGS-113） */
export const lowestRank = (item: SettingItem): Rank => (item.type === 'keepout' ? 2 : item.rank);

/** 申請の理由・効果・安全のルール案、不承認の理由、承認に添える言葉の長さの上限（運行管理システムと同じ。前後の空白は数えない） */
export const CHANGE_TEXT_MAX = 500;
/** L3 の申請で同意を求める誓約の3項目。運行管理システムは、同意した文を申請に残し、3項目そろっているかを確かめる（packages/domain の CHANGE_REQUEST_PLEDGES と同じ文。pledges.test.ts で確かめる） */
export const CHANGE_PLEDGES = ['上記の安全ルールを守り、関係者に周知します。', '問題が起きたときは、直ちに報告し、元の値へ戻す申請をします。', '安全上限を超える運用は行いません。'];
/** 入力欄に添える「500字以内」の目安 */
export const TEXT_LIMIT_HINT = `${CHANGE_TEXT_MAX}字以内`;

// 必要な承認の人数（申請者以外の管理者）
export const needApprovals = (rank: number) => (rank >= 3 ? 2 : 1);

export const RANKS = {
  1: { short: 'L1', name: '低', desc: '安全に関係せず、すぐ元に戻せる。全車両に影響しても、見え方や通知の範囲にとどまる', badge: '危険度 L1（低）', tone: 'green', cls: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300', sub: '変更したい項目を選び、理由を添えて申請します。', approvers: 1, need: '管理者 1 人', step: '管理者 1 人', when: 'すぐに反映', reflect: '承認されると、すぐに設定へ反映されます。' },
  2: { short: 'L2', name: '中', desc: '車両の動きに間接的に影響する。誤ると効率が落ちたり車両が止まったりするが、衝突などの危険は直接ない', badge: '危険度 L2（中）', tone: 'amber', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300', sub: '変更したい項目を選び、理由と効果を添えて申請します。', approvers: 1, need: '管理者 1 人', step: '管理者 1 人', when: '次の待機時', reflect: '走行中の車両には、次の待機時に反映されます。' },
  3: { short: 'L3', name: '高', desc: '車両の動きや安全に直結する。誤ると衝突・接触や、人への危険につながる', badge: '危険度 L3（高）', tone: 'red', cls: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300', sub: '理由・効果・安全ルール案を添えて、誓約のうえ申請します。', approvers: 2, need: '申請者以外の管理者 2 人', step: '管理者 2 人', when: '停止中のみ', reflect: '対象の車両が停止中のときだけ反映されます。SHRAGD にも通知されます。' },
} as const;

export type ReqStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'APPLIED';
export const REQ_STATUS: Record<ReqStatus, { label: string; cls: string }> = {
  PENDING: { label: '承認待ち', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
  APPROVED: { label: '変更待ち', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' },
  REJECTED: { label: '不承認', cls: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' },
  WITHDRAWN: { label: '取り下げ', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-400' },
  APPLIED: { label: '変更済み', cls: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' },
};

export interface Review {
  name: string;
  /** 回答した利用者の ID（削除された利用者は null） */
  userId: string | null;
  decision: 'APPROVE' | 'REJECT';
  comment: string;
  at: number;
}

export interface ChangeRequest {
  id: string;
  key: string;
  label: string;
  rank: Rank;
  cur: string; // 申請したときの値
  value: string; // 希望する値
  reason: string;
  effect: string;
  rule: string;
  pledgedAt: number | null;
  status: ReqStatus;
  direct: boolean; // 管理者が申請なしで変更した記録
  requester: string;
  /** 申請者の利用者 ID（本人かどうかは名前ではなくこれで見る。名前は変えられるため。SETTINGS-097） */
  requesterId: string | null;
  reviews: Review[];
  /** 承認した管理者の数と、要る承認の数（運行管理システムが数える。SETTINGS-090） */
  approvals: number;
  approvalsNeeded: number;
  appliedValue: string | null;
  appliedBy: string | null;
  signature: string | null;
  appliedAt: number | null;
  at: number;
  updatedAt: number;
}
export const approvalsOf = (r: ChangeRequest) => r.reviews.filter((v) => v.decision === 'APPROVE');
export const isOpenReq = (r: { status: ReqStatus }) => r.status === 'PENDING' || r.status === 'APPROVED';
/** 自分の申請か。名前ではなく利用者 ID で見る（名前は変えられるため。SETTINGS-097・099） */
export const isMyReq = (r: ChangeRequest, userId: string) => r.requesterId === userId;

/**
 * 申請の一覧の並び（運行管理システムと同じ。domain の orderChangeRequests。SETTINGS-074・102）。
 * 処理中の申請を先に、申請した日時の古い順。そのあとに、終わった申請と直接の変更の記録を、申請した日時の新しい順
 */
export function orderReqs<T extends { status: ReqStatus; at: number }>(list: readonly T[]): T[] {
  const open = list.filter(isOpenReq).sort((a, b) => a.at - b.at);
  const done = list.filter((r) => !isOpenReq(r)).sort((a, b) => b.at - a.at);
  return [...open, ...done];
}

/** 処理中の申請の要約（だれの申請でも、全員が見られる。理由などの中身は無い。SETTINGS-082） */
export interface OpenReqSummary {
  key: string;
  label: string;
  status: ReqStatus;
  requester: string;
  at: number;
}

/** 項目を最後に変えた人と日時（SETTINGS-100）。変えた人が消されていれば by が null */
export interface SettingChange {
  by: string | null;
  at: number;
}

/** 申請のお知らせ（運行管理システムが利用者ごとに残す。REJECTED: 自分の申請が不承認になった。APPLIED: 設定が変わった） */
export interface SettingNotice {
  id: string;
  kind: 'REJECTED' | 'APPLIED';
  requestId: string;
  key: string;
  label: string;
  before: string;
  after: string;
  by: string;
  comment: string | null;
  at: number;
}
