// 画面全体の状態と操作。
// データはバックエンド（REST API と Socket.IO）から取り、画面はここを通して読み書きする。
// まだできない操作（地図の切り替えなど）は NOT_SUPPORTED で止める。
// 運行の設定（バッテリーのしきい値）はサーバーに保存し、全端末で共有する。
// 設定の変更は、申請・承認・サイン付きの変更を通す（下の「設定変更の申請」）。
import { useSyncExternalStore } from 'react';
import { emergencyCodeOf, hasLatchedCause } from '@ve-con/domain';
import { emergencyCauses } from './emergencyCauses';
import { isAxiosError } from 'axios';
import { api } from '../api/api';
import { emitWithAck, socket, type SocketAck } from '../api/socket';
import { demoOn, resetDemo, setDemoEnabled, setDemoUser } from '../api/demo'; // 【仮】デモモード
import { DEFAULT_MAP_ID, hasMap, MAP_IDS, setActiveMap, setMapWaypoints, type ServerWaypoint } from './map';
import {
  approvalsOf,
  ERR,
  fmtSetting,
  orderReqs,
  SETTING_ITEMS,
  type ChangeRequest,
  type OpenReqSummary,
  type SettingChange,
  type SettingNotice,
  type Rank,
  type ReqStatus,
  isFree,
  pathLen,
  wpByName,
  WAYPOINTS,
  type Hist,
  type Level,
  type Log,
  type Note,
  type Undelivered,
  type Phase,
  type Pt,
  type Role,
  type Task,
  TS,
  type TStatus,
  type User,
  type Vehicle,
  type VStatus,
} from './data';

// ---------------------------------------------------------------
// 型
// ---------------------------------------------------------------
// path は開いたときのページ。別のページへ移ったら閉じる（closeDrawerOnPageChange）
export type DrawerState = { type: 'vehicle' | 'task' | 'log'; id: string; path: string } | null;

export type ModalBody =
  | {
      kind: 'confirm';
      title: string;
      body: string;
      detail?: string[];
      ok: string;
      danger?: boolean;
      check?: string; // チェックを入れないと OK を押せない
      onOk: () => void;
    }
  | { kind: 'taskForm'; mode: 'create' | 'edit'; taskId?: string }
  | { kind: 'assign'; taskId: string; fromCreate?: boolean }
  | { kind: 'password' }
  | { kind: 'user'; userId?: string }
  | { kind: 'vehicle'; vehicleId?: string };
export type ModalState = (ModalBody & { openedAt: number }) | null;

export type PopoverState = {
  kind: 'conn' | 'bell' | 'user' | 'veh' | 'wp';
  x: number;
  y: number;
  right?: boolean;
  id?: string;
} | null;

export type MapMode = { type: 'goto' | 'pose'; vid: string; p?: Pt; cursor?: Pt } | null;
export type Toast = { id: number; msg: string; type: 'info' | 'ok' | 'warn' | 'error' };

// バックエンドの形（GET /api/vehicles, /api/tasks, /api/logs）
interface ApiVehicle {
  id: string;
  name: string;
  status: VStatus;
  batteryLevel: number | null;
  currentX: number;
  currentY: number;
  currentTheta: number | null;
  currentMapId: string | null;
  lastHeartbeat: string | null;
  cameraUrl?: string | null;
  camera2Url?: string | null;
}
interface ApiTask {
  id: string;
  title: string;
  status: TStatus;
  priority: number;
  assignedVehicleId: string | null;
  startLocation: string | null;
  targetLocation: string | null;
  scheduledAt: string | null;
  autoAssign?: boolean;
  autoDispatchNote?: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  createdByUser?: { username: string } | null;
  histories?: { status: TStatus; note: string | null; timestamp: string }[];
}
interface ApiLog {
  id: string;
  vehicleId: string | null;
  level: Level;
  message: string;
  details?: Record<string, unknown> | null;
  timestamp: string;
}
// Socket の vehicle:update（届いた項目だけ入っている）
interface VehicleUpdate {
  id: string;
  name?: string;
  status?: VStatus;
  batteryLevel?: number | null;
  currentX?: number | null;
  currentY?: number | null;
  currentTheta?: number | null;
  emergencyReason?: string | null;
  emergencyCode?: string | null;
  emergencySource?: string | null;
  currentMapId?: string | null;
  cameraUrl?: string | null; // 車両の設定でカメラの URL が変わったとき
  camera2Url?: string | null;
  telemetry?: {
    speed?: number;
    locQuality?: number;
    piTemp?: number;
    esp32?: boolean;
    lidarHz?: number;
    vbat?: number;
    phase?: string;
    goal?: string;
    paused?: boolean;
    mode?: string; // NAV・WAIT・MANUAL・PAUSED・HOLD・RETRY_WAIT・IDLE・OFFLINE
    note?: string; // mode の補足（HOLD の理由など）
    scan8?: (number | null)[]; // LiDAR 8 方向の距離 [m]（Vehicle.scan8 と同じ並び）
    usFront?: number | null; // 前の超音波の距離 [m]
  };
  // 【仮】デモモードのときだけ届く（実機の telemetry には無い項目）
  demo?: { paused: boolean; route: Pt[]; routeTotal: number; mode: Vehicle['mode']; wait: number; progress: number | null };
}

// ---------------------------------------------------------------
// 状態
// ---------------------------------------------------------------
// 端末ごとに覚えておく表示の設定（ブラウザに保存）
const PREF_KEY = 'vecom_prefs';
export type Theme = 'light' | 'gray' | 'dark';
const THEMES: Theme[] = ['light', 'gray', 'dark'];
// 地図を開いたときの表示倍率 [%]（100 = 地図の全体）
export const MAP_ZOOMS = [100, 125, 150, 200] as const;
export type MapZoom = (typeof MAP_ZOOMS)[number];
// notify: 受け取る通知の種類（設定 → 表示）。INFO = お知らせ / WARN = 警告 / ERROR = 異常
type Prefs = { theme: Theme; view: { grid: boolean; path: boolean; labels: boolean }; sound: boolean; notify: Record<Level, boolean>; demo?: boolean; mapZoom?: MapZoom };
export type OpsSettings = { battWarn: number; battMin: number };
const loadPrefs = (): Partial<Prefs> => {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') as Partial<Prefs>;
  } catch {
    return {};
  }
};
const prefs = loadPrefs();

// 【仮】デモモード（前回オンにしたままなら、そのまま始める）
const demoAtStart = prefs.demo === true;
if (demoAtStart) setDemoEnabled(true);

// 実サーバーとの接続状態。デモ中は画面に出さないが、デモをやめたときに戻すために覚えておく
const real = { server: false, mqtt: true };

export const S = {
  user: { id: '', name: '', role: 'VIEWER' as Role }, // id は利用者 ID（本人かどうかはこれで見る。デモ中はユーザー名）
  demo: demoAtStart,
  mqtt: true, // サーバー⇔MQTT（system:status で更新）
  server: demoAtStart, // ブラウザ⇔サーバー（Socket.IO の接続）
  loaded: false,
  vehicles: [] as Vehicle[],
  tasks: [] as Task[],
  logs: [] as Log[],
  notes: [] as Note[],
  undelivered: [] as Undelivered[], // 緊急停止がまだ届いていない車両（画面の上部の赤い帯。FLEET-036・037）
  users: [] as User[], // 管理者は全員、それ以外はログイン中の本人だけ
  toasts: [] as Toast[],
  drawer: null as DrawerState,
  modal: null as ModalState,
  popover: null as PopoverState,
  mapMode: null as MapMode,
  mapPick: null as string | null, // 画面で選んだ地図（運行モニター・地図の画面の切り替え）
  view: { grid: false, path: true, labels: true, ...prefs.view },
 theme: (THEMES.includes(prefs.theme as Theme) ? prefs.theme : 'light') as Theme,
  sound: prefs.sound ?? true,
  mapZoom: (MAP_ZOOMS.includes(prefs.mapZoom as MapZoom) ? prefs.mapZoom : 100) as MapZoom,
  notify: { INFO: true, WARN: true, ERROR: true, ...prefs.notify } as Record<Level, boolean>,
  // 運行の設定。battWarn・battMin はサーバー（GET /api/settings）から読む。maxSpeed・obstacle は表示だけ
  ops: { battWarn: 30, battMin: 20, maxSpeed: 0.4, obstacle: 0.45 }, // maxSpeed は m/s
  // 申請できる設定項目の今の値（GET /api/settings の values）
  values: Object.fromEntries(SETTING_ITEMS.map((i) => [i.key, i.def])) as Record<string, string>,
  changes: {} as Record<string, SettingChange>, // 項目ごとに、最後に変えた人と日時（GET /api/settings の changes。一度も変えていない項目は無い。SETTINGS-100）
  requests: [] as ChangeRequest[], // 管理者はすべて、それ以外は自分の申請だけ。処理中を古い順に先に、ほかは新しい順（SETTINGS-102）
  openReqs: [] as OpenReqSummary[], // 処理中の申請の要約（だれの申請でも。GET /api/change-requests/open。SETTINGS-082）
  notices: [] as SettingNotice[], // 自分あての申請のお知らせのうち、まだ読んでいないもの（GET /api/notices）
  waiting: 0, // 自分（管理者）の対応を待つ申請の件数（GET /api/change-requests/waiting-count）
  seq: { note: 1, toast: 1 },
};

let version = 0;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
// 表示する地図：地図で指定中の車両 → 車両詳細のページの車両 → 開いている車両 → 画面で選んだ地図 → 最初の車両 → demo_map
export function wantedMapId(): string {
  const pageVid = window.location.hash.match(/^#\/vehicles\/([^/?]+)/)?.[1];
  const ids = [
    S.mapMode && veh(S.mapMode.vid)?.mapId,
    pageVid && veh(decodeURIComponent(pageVid))?.mapId,
    S.drawer?.type === 'vehicle' ? veh(S.drawer.id)?.mapId : null,
    S.mapPick,
    S.vehicles.find((v) => hasMap(v.mapId))?.mapId,
  ];
  return ids.find(hasMap) ?? DEFAULT_MAP_ID;
}

/** 地図を選ぶ（運行モニター・地図の画面）。開いている車両が別の地図なら、ドロワーは閉じる */
export function pickMap(id: string) {
  S.mapPick = id;
  if (S.drawer?.type === 'vehicle' && veh(S.drawer.id)?.mapId !== id) S.drawer = null;
  emit();
}

/** 地図の表示の項目（グリッド・経路・名前）を切り替えて、ブラウザに保存する */
export function toggleView(k: keyof typeof S.view) {
  S.view[k] = !S.view[k];
  savePrefs();
  emit();
}

export function emit() {
  setActiveMap(wantedMapId());
  version++;
  listeners.forEach((f) => f());
}
export function useStore() {
  useSyncExternalStore(subscribe, () => version);
  return S;
}

// 表示の設定をブラウザに保存する
export function savePrefs() {
  try {
    const p: Prefs = { theme: S.theme, view: S.view, sound: S.sound, notify: S.notify, demo: S.demo, mapZoom: S.mapZoom };
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
  } catch {
    /* 保存できない環境では何もしない */
  }
}

// ---------------------------------------------------------------
// 小物
// ---------------------------------------------------------------
export const now = () => Date.now();
export const veh = (id: string | null | undefined) => S.vehicles.find((v) => v.id === id);
export const task = (id: string | null | undefined) => S.tasks.find((t) => t.id === id);
export const canOperate = () => S.user.role !== 'VIEWER';
export const isAdmin = () => S.user.role === 'ADMIN';
export const nav = (path: string) => {
  window.location.hash = '#' + path;
};
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : null);

// ---- 通知（ヘッダーのベル）----
// 受け取る種類（設定 → 表示）で絞ったもの。消してはいないので、種類をオンに戻すとまた出る
// 安全の知らせ（always。FLEET-036）は、種類を受け取らない設定でも出す
export const visibleNotes = () => S.notes.filter((n) => n.always || S.notify[n.level]);

function addNote(vid: string | null, text: string, level: Level, at = now(), extra: Pick<Note, 'key' | 'always'> = {}) {
  S.notes.unshift({ id: S.seq.note++, vid, text, at, read: false, level, ...extra });
  if (S.notes.length > 200) S.notes.length = 200;
}

/** 運行管理システムが役割を選んで送る知らせ（notice:new）。DB には残らず、ログインしている端末にだけ届く */
type ApiRoleNotice = { key: string; level: Level; text: string; vehicleId: string | null; always: boolean; at: string };

// まだバックエンドに無い機能
export const NOT_SUPPORTED = '未対応です';
export function notSupported() {
  toast(NOT_SUPPORTED, 'warn');
}

export function toast(msg: string, type: Toast['type'] = 'info') {
  const id = S.seq.toast++;
  S.toasts.push({ id, msg, type });
  emit();
  setTimeout(() => {
    S.toasts = S.toasts.filter((t) => t.id !== id);
    emit();
  }, 4000);
}

// API のエラーから、画面に出す文言を取り出す
// 応答にコードがあれば、画面の言葉で文を作る（docs/architecture.md の 11章）
const errFromCode = (e: unknown): string | null => {
  if (!isAxiosError(e)) return null;
  const d = e.response?.data as { code?: string; from?: TStatus; to?: TStatus } | undefined;
  if (d?.code === 'BAD_TRANSITION' && d.from && d.to) return `状態を ${TS[d.from]} から ${TS[d.to]} には変更できません`;
  return null;
};
const errMsg = (e: unknown, fallback: string) =>
  errFromCode(e) ||
  (isAxiosError(e) && (e.response?.data as { error?: string; message?: string } | undefined)?.error) ||
  (isAxiosError(e) && (e.response?.data as { message?: string } | undefined)?.message) ||
  fallback;

// ---------------------------------------------------------------
// バックエンドの形 → 画面の形
// ---------------------------------------------------------------
const isActive = (s: TStatus) => s === 'ASSIGNED' || s === 'IN_PROGRESS';

function toTask(a: ApiTask, prev?: Task): Task {
  return {
    id: a.id,
    no: a.id.slice(0, 8),
    title: a.title,
    start: a.startLocation ?? '',
    target: a.targetLocation ?? '',
    priority: a.priority,
    status: a.status,
    vehicleId: a.assignedVehicleId,
    createdBy: a.createdByUser?.username ?? '—',
    createdAt: ms(a.createdAt) ?? 0,
    scheduledAt: ms(a.scheduledAt),
    autoAssign: a.autoAssign ?? true,
    autoNote: a.autoDispatchNote ?? null,
    startedAt: ms(a.startedAt),
    completedAt: ms(a.completedAt),
    progress: a.status === 'COMPLETED' ? 100 : (prev?.progress ?? null),
    history: prev?.history ?? [],
    historyLoaded: prev?.historyLoaded ?? false,
  };
}

function toLog(a: ApiLog): Log {
  return {
    id: Number(a.id),
    at: ms(a.timestamp) ?? now(),
    vid: a.vehicleId,
    level: a.level,
    message: a.message,
    details: a.details ?? undefined,
  };
}

function toVehicle(a: ApiVehicle, prev?: Vehicle): Vehicle {
  return {
    id: a.id,
    name: a.name || a.id,
    x: a.currentX,
    y: a.currentY,
    theta: a.currentTheta ?? 0,
    status: a.status,
    battery: a.batteryLevel,
    speed: prev?.speed ?? null,
    loc: prev?.loc ?? null,
    piTemp: prev?.piTemp ?? null,
    esp32: prev?.esp32 ?? null,
    lidarHz: prev?.lidarHz ?? null,
    vbat: prev?.vbat ?? null,
    scan8: prev?.scan8 ?? null,
    usFront: prev?.usFront ?? null,
    sensorAt: prev?.sensorAt ?? 0,
    online: a.status !== 'OFFLINE',
    mapId: a.currentMapId ?? prev?.mapId ?? null,
    paused: false,
    wait: 0,
    taskId: null,
    phase: prev?.phase ?? null,
    route: [],
    routeTotal: 1,
    goal: prev?.goal ?? null,
    rosMode: prev?.rosMode ?? null,
    note: prev?.note ?? null,
    mode: 'IDLE',
    err: prev?.status === 'ERROR' && a.status === 'ERROR' ? prev.err : null,
    prevStatus: a.status,
    camera: a.cameraUrl ?? '',
    camera2: a.camera2Url ?? '',
    lastHb: ms(a.lastHeartbeat) ?? 0,
  };
}

// 異常の中身を作る（届いた code / reason、無ければ最新の ERROR ログから。解除が要るか・見失っているかは、原因の集まりから）
function makeErr(v: Vehicle, reason?: string | null, code?: string | null, source?: string | null) {
  const causes = emergencyCauses(S.logs, v.id, now(), code);
  // 示す記録は、今も続いている原因のうち一番新しいもの（解除済みの緊急停止の記録を示して、また「解除…」を出さないように）
  const errors = S.logs.filter((l) => l.vid === v.id && l.level === 'ERROR');
  const log = errors.find((l) => causes.has(emergencyCodeOf(l.details?.code))) ?? errors[0];
  const d = (log?.details ?? {}) as { code?: unknown; source?: unknown; reason?: unknown };
  const c = code || (typeof d.code === 'string' ? d.code : '') || 'UNKNOWN';
  if (!causes.size) causes.add(c);
  v.err = {
    code: c,
    reason: reason || (typeof d.reason === 'string' ? d.reason : '') || log?.message || '異常が発生しました',
    // 原因は1つとは限らないので、ボタンは原因の集まりで決める（緊急停止中に見失っても、解除と現在地の設定の両方へ進めるように）
    latched: hasLatchedCause(causes), // 解除の操作が要るのは、Web からの緊急停止と原因が分からない異常（一覧に無い原因も。SAFETY-020）
    lost: causes.has('LOCALIZATION_LOST'),
    source: source || (typeof d.source === 'string' ? d.source : '') || '—',
    at: log?.at ?? now(),
  };
}

// 車両と実行中タスクをつなぐ（vehicle.taskId・行き先・モード）
function relink() {
  S.vehicles.forEach((v) => {
    const t = S.tasks
      .filter((x) => x.vehicleId === v.id && isActive(x.status))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    v.taskId = t?.id ?? null;
    v.mode = t ? 'TASK' : 'IDLE';
    if (t && !v.goal) v.goal = t.status === 'ASSIGNED' ? t.start : t.target;
    if (!t) v.phase = null;
    if (v.status === 'ERROR' && !v.err) makeErr(v);
    if (v.status !== 'ERROR') v.err = null;
  });
}

// ---------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------
async function loadVehicles() {
  const res = await api.get<ApiVehicle[]>('/vehicles');
  S.vehicles = res.data.map((a) => toVehicle(a, veh(a.id)));
}
async function loadTasks() {
  const res = await api.get<ApiTask[]>('/tasks', { params: { includeCancelled: true } });
  S.tasks = res.data.map((a) => toTask(a, task(a.id)));
}
async function loadLogs() {
  const res = await api.get<ApiLog[]>('/logs', { params: { limit: 200 } });
  S.logs = res.data.map(toLog);
}

async function loadSettings() {
  const res = await api.get<{ ops: OpsSettings; values?: Record<string, string>; changes?: Record<string, { byName: string | null; at: string }> }>('/settings');
  applyOps(res.data.ops);
  applyValues(res.data.values);
  S.changes = Object.fromEntries(Object.entries(res.data.changes ?? {}).map(([k, c]) => [k, { by: c.byName, at: ms(c.at) ?? 0 }]));
}
function applyValues(v: Record<string, string> | undefined) {
  if (v) Object.assign(S.values, v);
}
function applyOps(o: Partial<OpsSettings> | undefined) {
  if (typeof o?.battWarn === 'number') S.ops.battWarn = o.battWarn;
  if (typeof o?.battMin === 'number') S.ops.battMin = o.battMin;
}

// ログ画面で取ったログ（S.logs に無い古いもの）も、ドロワーで開けるように覚えておく
const pagedLogs = new Map<number, Log>();
export function keepLogs(list: Log[]) {
  if (pagedLogs.size > 5000) pagedLogs.clear();
  list.forEach((l) => pagedLogs.set(l.id, l));
}
export const findLog = (id: number) => S.logs.find((x) => x.id === id) ?? pagedLogs.get(id);
export { toLog };
export type { ApiLog };

export async function loadTaskHistory(id: string) {
  try {
    const res = await api.get<ApiTask>(`/tasks/${id}`);
    const t = task(id);
    if (!t) return;
    t.history = (res.data.histories ?? []).map(
      (h): Hist => ({ at: ms(h.timestamp) ?? 0, status: h.status, note: h.note ?? '' }),
    );
    t.historyLoaded = true;
    emit();
  } catch (e) {
    console.error('タスクの履歴の取得に失敗しました:', e);
  }
}

/**
 * 管理者が直した地図の地点を、運行管理システムから読んで入れ替える（spec/map/waypoint-editing.feature）。
 * まだ一度も直していない地図（版 0）は、今までどおり地点のファイルの中身を使う
 */
async function loadMapWaypoints(mapId: string) {
  try {
    const { data } = await api.get<{ revision: number; waypoints: ServerWaypoint[] }>(`/maps/${encodeURIComponent(mapId)}/waypoints`);
    if (data.revision > 0) setMapWaypoints(mapId, data.waypoints);
  } catch {
    // 読めなければ、地点のファイルの中身のまま
  }
}

async function reloadAll() {
  loadAccount(); // 失敗しても、ほかの表示は続ける
  // 失敗しても、ほかの表示は続ける。読めたら描き直す
  void Promise.all(MAP_IDS.map(loadMapWaypoints)).then(() => emit());
  try {
    await Promise.all([loadVehicles(), loadTasks(), loadLogs(), loadSettings()]);
    relink();
    S.loaded = true;
    emit();
    reloadRequests(); // 失敗しても、ほかの表示は続ける
    loadNotices();
  } catch (e) {
    console.error('データの取得に失敗しました:', e);
    toast('運行管理システムからデータを取得できませんでした', 'error');
  }
}

// ---------------------------------------------------------------
// ログイン中のユーザーとユーザー一覧（GET /api/me、GET /api/users）
// ---------------------------------------------------------------
interface ApiUser {
  id: string;
  username: string;
  email: string;
  role: Role;
  createdAt: string;
}
const toUser = (a: ApiUser): User => ({
  id: a.id,
  name: a.username,
  email: a.email,
  role: a.role,
  created: new Date(a.createdAt).toLocaleDateString('ja-JP'),
});

async function loadUsers() {
  if (S.user.role !== 'ADMIN') return;
  const res = await api.get<ApiUser[]>('/users');
  S.users = res.data.map(toUser);
}

// 権限は管理者が変えることがあるので、つながるたびにサーバーの最新を読む
async function loadAccount() {
  if (S.demo) return; // 【仮】デモ中はユーザーのAPIを使わない
  try {
    const res = await api.get<{ user: ApiUser }>('/me');
    const me = toUser(res.data.user);
    S.user = { id: me.id, name: me.name, role: me.role };
    S.users = [me];
    await loadUsers();
    emit();
  } catch (e) {
    console.error('ユーザー情報の取得に失敗しました:', e);
  }
}

async function reloadTasks() {
  try {
    await loadTasks();
    relink();
    emit();
    if (S.drawer?.type === 'task') loadTaskHistory(S.drawer.id);
  } catch (e) {
    console.error('タスクの取得に失敗しました:', e);
  }
}

// ---------------------------------------------------------------
// Socket.IO の受信（接続は AuthContext がログイン中だけ行う）
// ---------------------------------------------------------------
let listening = false;
let inSession = false; // ログイン中か（デモのイベントをログアウト中に受けないように）

// 【仮】実サーバーのイベントはデモ中は無視し、デモのイベントは同じ処理で受ける
function on<T>(event: string, fn: (payload: T) => void) {
  socket.on(event, (payload: T) => {
    if (!S.demo) fn(payload);
  });
  demoOn<T>(event, (payload) => {
    if (inSession) fn(payload);
  });
}

function listen() {
  if (listening) return;
  listening = true;

  socket.on('connect', () => {
    real.server = true;
    if (S.demo) return;
    S.server = true;
    reloadAll(); // 切断中の変化を取りこぼさないよう、つながるたびに取り直す
  });
  socket.on('disconnect', () => {
    real.server = false;
    if (S.demo) return;
    S.server = false;
    emit();
  });

  socket.on('system:status', (st: { mqtt?: boolean }) => {
    if (typeof st?.mqtt !== 'boolean') return;
    real.mqtt = st.mqtt;
    if (!S.demo && st.mqtt !== S.mqtt) {
      S.mqtt = st.mqtt;
      emit();
    }
  });

  on('vehicle:update', (u: VehicleUpdate) => {
    const v = veh(u.id);
    if (!v) {
      loadVehicles().then(() => {
        relink();
        emit();
      });
      return;
    }
    if (u.name !== undefined) v.name = u.name;
    if (u.cameraUrl !== undefined) v.camera = u.cameraUrl ?? '';
    if (u.camera2Url !== undefined) v.camera2 = u.camera2Url ?? '';
    if (u.batteryLevel !== undefined) v.battery = u.batteryLevel;
    if (u.currentMapId && u.currentMapId !== v.mapId) {
      // 別の地図に変わったら通知する（最初に分かったときは通知しない）
      if (v.mapId) addNote(v.id, `${v.name}: 地図が ${v.mapId} から ${u.currentMapId} に変わりました`, 'INFO');
      v.mapId = u.currentMapId;
    }
    if (u.currentX != null) v.x = u.currentX;
    if (u.currentY != null) v.y = u.currentY;
    if (u.currentTheta != null) v.theta = u.currentTheta;
    const tm = u.telemetry;
    if (tm) {
      if (tm.speed !== undefined) v.speed = tm.speed;
      if (tm.locQuality !== undefined) v.loc = tm.locQuality;
      if (tm.piTemp !== undefined) v.piTemp = tm.piTemp;
      if (tm.esp32 !== undefined) v.esp32 = tm.esp32;
      if (tm.lidarHz !== undefined) v.lidarHz = tm.lidarHz;
      if (tm.vbat !== undefined) v.vbat = tm.vbat;
      if (tm.scan8 !== undefined) v.scan8 = tm.scan8;
      if (tm.usFront !== undefined) v.usFront = tm.usFront;
      if (tm.scan8 !== undefined || tm.usFront !== undefined) v.sensorAt = now();
      if (tm.phase !== undefined) v.phase = (['TO_START', 'LOADING', 'TO_TARGET', 'UNLOADING'].includes(tm.phase) ? tm.phase : null) as Phase | null;
      if (tm.goal !== undefined) v.goal = tm.goal || null;
      if (tm.paused !== undefined) v.paused = tm.paused;
      if (tm.mode !== undefined) {
        const prevMode = v.rosMode;
        v.rosMode = tm.mode || null;
        // 移動が終わった・待ちに入った・手動操縦に切り替わったときに、前の経路を消す。
        // （Nav2 の経路は走り出す直前に1回だけ届き、その直後の telemetry はまだ IDLE のことがあるので、
        //   「IDLE を受け取ったら消す」だと届いたばかりの経路まで消してしまう。切り替わった瞬間だけ消す）
        if (!u.demo && prevMode !== v.rosMode && ['IDLE', 'WAIT', 'MANUAL', 'OFFLINE'].includes(v.rosMode ?? '')) v.route = [];
      }
      if (tm.note !== undefined) v.note = tm.note || null;
    }
    if (u.status !== undefined) {
      if (u.status === 'ERROR' && (v.status !== 'ERROR' || u.emergencyReason)) {
        if (v.status !== 'ERROR') v.prevStatus = v.status;
        v.status = 'ERROR';
        makeErr(v, u.emergencyReason, u.emergencyCode, u.emergencySource);
      } else if (u.status !== 'ERROR') {
        v.status = u.status;
        v.err = null;
      }
      v.online = v.status !== 'OFFLINE';
    }
    // 【仮】デモの経路・一時停止・進捗
    if (u.demo) {
      v.paused = u.demo.paused;
      v.route = u.demo.route;
      v.routeTotal = u.demo.routeTotal;
      v.mode = u.demo.mode;
      v.wait = u.demo.wait;
      const t = task(v.taskId);
      if (t && u.demo.progress != null) t.progress = u.demo.progress;
    } else if (tm && !v.taskId) {
      // 実機：タスクでない移動（地点へ移動・ホームへ戻る）は「走っていて行き先がある」で判断する
      v.mode = v.status === 'RUNNING' && v.goal ? 'GOTO' : 'IDLE';
    }
    // オフラインになったら経路は消す（移動の終わりは上の rosMode の切り替わりで消している）
    if (!u.demo && v.status === 'OFFLINE') v.route = [];
    v.lastHb = now();
    emit();
  });

  on('log:new', (a: ApiLog) => {
    const l = toLog(a);
    if (S.logs.some((x) => x.id === l.id)) return;
    S.logs.unshift(l);
    if (S.logs.length > 500) S.logs.length = 500;
    // 地図の切り替えの結果（backend が details.kind = 'MAP' で残す）。
    // 切り替わった（CHANGED）ことは vehicle:update の地図の変化でお知らせを出すので、ここでは待ち・失敗などだけ出す。音は鳴らさない
    const mapState = l.details?.kind === 'MAP' ? String(l.details.state ?? '') : null;
    if (l.details?.kind === 'NOTICE') {
      // 役割を選んで知らせる記録（緊急停止が届いていない・一時停止が続いている）。ベルには notice:new で届くので、ここでは出さない。
      // 異常の音は、ベルに出る人（notice:new が届く人）にだけ鳴らす
    } else if (mapState !== null) {
      if (l.vid && mapState !== 'CHANGED') {
        const v = veh(l.vid);
        addNote(l.vid, `${v?.name ?? l.vid}: ${l.message}`, l.level, l.at);
      }
    } else if (l.level === 'ERROR' && l.vid) {
      const v = veh(l.vid);
      addNote(l.vid, `${v?.name ?? l.vid}: ${l.message}`, 'ERROR', l.at);
      if (S.sound && S.notify.ERROR) playAlarm(); // 「異常」を受け取らない設定なら音も鳴らさない
      // 異常の理由と原因の集まりをログで補う（vehicle:update より後に届いた場合・異常停止中に別の原因が足された場合）
      if (v && v.status === 'ERROR' && v.err) makeErr(v, v.err.code === 'UNKNOWN' ? null : v.err.reason, v.err.code === 'UNKNOWN' ? null : v.err.code, v.err.source);
    } else if (l.level === 'WARN' && l.vid) {
      // 警告（オフラインになった・PC1 との接続が切れた・タスクの中止など）
      const v = veh(l.vid);
      addNote(l.vid, `${v?.name ?? l.vid}: ${l.message}`, 'WARN', l.at);
    }
    emit();
  });

  // 役割を選んで送られる知らせ（管理者だけ・オペレーターと管理者だけ。自分あての申請のお知らせ notices:new とは別）。
  // 同じ名前の知らせは新しいほうに置き換える
  on('notice:new', (n: ApiRoleNotice) => {
    S.notes = S.notes.filter((x) => x.key !== n.key);
    addNote(n.vehicleId, n.text, n.level, ms(n.at) ?? now(), { key: n.key, always: n.always });
    if (n.level === 'ERROR' && S.sound && (n.always || S.notify.ERROR)) playAlarm();
    emit();
  });
  on('notice:clear', (n: { key: string }) => {
    S.notes = S.notes.filter((x) => x.key !== n.key);
    emit();
  });
  // 緊急停止がまだ届いていない車両の一覧（つながったときと、変わるたびに全部届く。FLEET-036・037）
  on('estop:undelivered', (p: { vehicles: Undelivered[] }) => {
    S.undelivered = p.vehicles;
    emit();
  });

  on('tasks:changed', () => {
    reloadTasks();
  });

  // マーカーの位置が直された（spec/map/marker-editing.feature）。知らせを出すのと地図の読み直しは features/map/markers.ts
  on('markers:changed', (e: unknown) => {
    window.dispatchEvent(new CustomEvent('vecom:markers-changed', { detail: e }));
  });

  // 地点が直された（spec/map/waypoint-editing.feature）。全員の地図の表示を切り替える。知らせを出すのは features/map/waypoints.ts
  on('waypoints:changed', (e: unknown) => {
    const mapId = (e as { mapId: string }).mapId;
    void loadMapWaypoints(mapId).then(() => {
      emit();
      window.dispatchEvent(new CustomEvent('vecom:waypoints-changed', { detail: e }));
    });
  });

  // 車両の登録・削除
  on('vehicles:changed', () => {
    loadVehicles()
      .then(() => {
        relink();
        if (S.drawer?.type === 'vehicle' && !veh(S.drawer.id)) S.drawer = null;
        emit();
      })
      .catch((e) => console.error('車両の取得に失敗しました:', e));
  });

  // タスクの進捗（PC1 の agv/{id}/task。進捗バーと「いま何をしているか」）
  on('task:progress', (p: { taskId: string; vehicleId: string; phase: string | null; progress: number | null }) => {
    const t = task(p.taskId);
    if (t && p.progress != null) t.progress = p.progress;
    const v = veh(p.vehicleId);
    if (v && p.phase) v.phase = p.phase as Phase;
    emit();
  });

  // 障害物までの距離（ラズパイの agv/{id}/clearance、1秒に5回）。telemetry の scan8・usFront と同じ形
  on('vehicle:clearance', (p: { id: string; scan8?: (number | null)[]; usFront?: number | null }) => {
    const v = veh(p.id);
    if (!v) return;
    if (Array.isArray(p.scan8) && p.scan8.length === 8) v.scan8 = p.scan8;
    if (p.usFront !== undefined) v.usFront = p.usFront;
    v.sensorAt = now();
    emit();
  });

  // Nav2 が計画した経路（PC1 の agv/{id}/path）。今の位置から経路をつなげて描く
  on('vehicle:path', (p: { id: string; points: Pt[] }) => {
    const v = veh(p.id);
    if (!v) return;
    v.route = p.points.length ? [{ x: v.x, y: v.y }, ...p.points] : [];
    v.routeTotal = Math.max(pathLen(v.route), 0.01);
    emit();
  });

  // 運行の設定の変更（ほかの端末で保存されたとき）
  on('settings:changed', (st: { ops?: OpsSettings; values?: Record<string, string> }) => {
    applyOps(st?.ops);
    applyValues(st?.values);
    emit();
    // 最後に変えた人と日時は、知らせに入っていないので読み直す（SETTINGS-100）
    loadSettings().then(emit, () => undefined);
  });

  // 設定変更の申請（申請・承認・不承認・変更）
  on('change-requests:changed', () => {
    reloadRequests();
  });

  // 審査を待つ申請が来た（申請した人を除く管理者にだけ届く。SETTINGS-076）
  on('change-requests:review-requested', (e: { settingLabel: string; rank: number; requestedByName: string }) => {
    toast(`承認待ちの申請が届きました：${e.settingLabel}（L${e.rank}・${e.requestedByName} さん）`, 'warn');
  });

  // 申請が変更待ちになった（承認した管理者にだけ届く。SETTINGS-086）
  on('change-requests:apply-requested', (e: { settingKey: string; settingLabel: string; requestedValue: string }) => {
    toast(`変更待ち：${e.settingLabel} を ${fmtSetting(e.settingKey, e.requestedValue)} に変更してください`, 'warn');
  });

  // 自分あての申請のお知らせ（不承認・設定が変わった。SETTINGS-091・115）
  on('notices:new', (a: ApiNotice) => {
    const n = toNotice(a);
    if (S.notices.some((x) => x.id === n.id)) return;
    S.notices.unshift(n);
    emit();
  });

  // ユーザーの追加・変更・削除（自分の名前が変わったときのため、本人の情報も読み直す）
  on('users:changed', () => {
    loadAccount();
  });
}

// ---------------------------------------------------------------
// 【仮】デモモードの切り替え（設定 → デモ）。この端末のブラウザだけで動き、サーバーには何も送らない
// ---------------------------------------------------------------
function clearData() {
  Object.assign(S, { requests: [], openReqs: [], notices: [], waiting: 0, vehicles: [], tasks: [], logs: [], notes: [], undelivered: [], drawer: null, modal: null, popover: null, mapMode: null });
  pagedLogs.clear();
}

export function setDemoMode(on: boolean) {
  S.demo = on;
  setDemoEnabled(on);
  savePrefs();
  clearData();
  S.server = on || real.server;
  S.mqtt = on || real.mqtt;
  emit();
  reloadAll();
  toast(on ? 'デモモードにしました（運行管理システム・実機には何も送りません）' : 'デモモードを終了し、実データに戻しました', on ? 'warn' : 'ok');
}

export function restartDemo() {
  if (!S.demo) return;
  resetDemo();
  clearData();
  emit();
  reloadAll();
  toast('デモを最初に戻しました', 'ok');
}

// ---------------------------------------------------------------
// ログイン・ログアウト（app/App.tsx から呼ぶ）
// ---------------------------------------------------------------
let logoutFn: () => void = () => {};

export function startSession(user: { id?: string; username: string; role: string }, logout: () => void) {
  logoutFn = logout;
  const role = (['ADMIN', 'OPERATOR', 'VIEWER'].includes(user.role) ? user.role : 'VIEWER') as Role;
  // デモ中は利用者 ID が無いので、ユーザー名を ID として使う（デモの申請も同じ）
  S.user = { id: S.demo ? user.username : (user.id ?? user.username), name: user.username, role };
  setDemoUser(user.username, role); // 【仮】デモの申請で「誰が」を使う
  S.users = [{ id: 'me', name: user.username, email: '—', role, created: '—' }];
  inSession = true;
  listen();
  real.server = socket.connected;
  if (real.server) S.server = true;
  reloadAll();
}

export function endSession() {
  inSession = false;
  Object.assign(S, { requests: [], openReqs: [], notices: [], waiting: 0, loaded: false, vehicles: [], tasks: [], logs: [], notes: [], undelivered: [], drawer: null, modal: null, popover: null, mapMode: null });
  emit();
}

export function logout() {
  S.popover = null;
  logoutFn();
}

// ---------------------------------------------------------------
// 画面の開け閉め
// ---------------------------------------------------------------
// 今のページ（#/tasks なら /tasks）。nav() で移した直後も、もう移った先のページを返す
const pagePath = () => window.location.hash.replace(/^#/, '').split('?')[0] || '/';

export function openVehicle(id: string) {
  S.drawer = { type: 'vehicle', id, path: pagePath() };
  S.popover = null;
  emit();
}
export function openTask(id: string) {
  S.drawer = { type: 'task', id, path: pagePath() };
  S.popover = null;
  emit();
  loadTaskHistory(id);
}
export function openLog(id: number) {
  S.drawer = { type: 'log', id: String(id), path: pagePath() };
  emit();
}
export function closeDrawer() {
  S.drawer = null;
  emit();
}
/** ページが変わったら、前のページで開いた詳細を閉じる（タスクの詳細を開いたまま記録の画面へ移ると、残っていた） */
export function closeDrawerOnPageChange() {
  if (S.drawer && S.drawer.path !== pagePath()) closeDrawer();
}
export function openModal(m: ModalBody) {
  S.modal = { ...m, openedAt: now() };
  S.popover = null;
  emit();
}
export function closeModal() {
  S.modal = null;
  emit();
}
export function togglePop(p: NonNullable<PopoverState>) {
  const cur = S.popover;
  S.popover = cur && cur.kind === p.kind && cur.id === p.id ? null : p;
  emit();
}
export function closePop() {
  if (!S.popover) return;
  S.popover = null;
  emit();
}

// ---------------------------------------------------------------
// 安全（緊急停止・解除）— Socket.IO の既存イベント
// ---------------------------------------------------------------
export async function estop(id: string) {
  const v = veh(id);
  // 通信断の車両にも送る（届くかもしれないので。届くまで運行管理システムが送り直す。SAFETY-057）
  if (!v || v.status === 'ERROR') return;
  const show = (res: SocketAck) => {
    if (res.ok) toast(`${v.name} に緊急停止を送信しました`, 'warn');
    else toast(`${v.name} の緊急停止: ${res.error}`, 'error');
  };
  // 5 秒を過ぎて届いた返事も示す。「応答がありません」のままにしない（SAFETY-059）
  show(await emitWithAck('manual_emergency_stop', { vehicleId: id }, { onLateAck: show }));
}

// 全車停止：止められる車両すべてに緊急停止を送る
export async function stopAll() {
  const targets = S.vehicles.filter((v) => v.online && v.status !== 'ERROR');
  if (!targets.length) return toast('止める対象の車両がありません', 'warn');
  const results = await Promise.all(targets.map((v) => emitWithAck('manual_emergency_stop', { vehicleId: v.id })));
  const ng = results.filter((r) => !r.ok);
  if (!ng.length) toast(`全車停止を送信しました（${targets.length}台）`, 'warn');
  else toast(`全車停止: ${targets.length - ng.length}台に送信、${ng.length}台は失敗（${ng[0].error}）`, 'error');
}

// 手動操縦（WASD）。押している間、0.2 秒ごとに速度を送る（linear: 前後 m/s、angular: 回転 rad/s、左回りが +）。
// サーバーは 0.6 秒届かなければ止める
export const manualDrive = (vehicleId: string, linear: number, angular: number) =>
  emitWithAck('manual_drive', { vehicleId, linear, angular });
// 「操縦を始める」〜「操縦をやめる」が 1 回の操縦。ログに残るのはこの開始と終了だけ
export const manualDriveStart = (vehicleId: string) => emitWithAck('manual_drive_start', { vehicleId });
export const manualDriveEnd = (vehicleId: string) => emitWithAck('manual_drive_end', { vehicleId });

export function askClear(id: string) {
  const v = veh(id);
  if (!v?.err) return;
  openModal({
    kind: 'confirm',
    title: `${v.name} の緊急状態を解除`,
    body: `${ERR[v.err.code] ?? v.err.code}：${v.err.reason}`,
    detail: [
      `原因コード: ${v.err.code}（${v.err.source}）`,
      '解除すると、車両に CLEAR_EMERGENCY を送ります。',
      '移動の途中だった場合、解除してもすぐには動きません（一時停止のまま）。「▶ 再開」を押すと続きを走ります。',
    ],
    check: '車両の周りに人や障害物がないことを確認しました',
    ok: '解除する',
    danger: true,
    onOk: () => clearEmergency(id),
  });
}

export async function clearEmergency(id: string) {
  const v = veh(id);
  if (!v) return;
  const res = await emitWithAck('acknowledge_emergency', { vehicleId: id });
  if (!res.ok) return toast(`${v.name} の解除: ${res.error}`, 'error');
  toast(`${v.name} を解除しました`, 'ok');
  // 移動の途中だったときは、一時停止のままになる（「再開」を押すまで動かない）
  if (res.note) toast(res.note, 'warn');
}

// ---------------------------------------------------------------
// 運行操作 — Socket.IO の vehicle_command（サーバーが docs/agv_protocol.md 2-1 の形で車両に送る）。
// 【仮】デモ中は、同じ命令をデモ（shared/api/demo.ts）が受け取る
// ---------------------------------------------------------------
type CommandType = 'PAUSE' | 'RESUME' | 'CONFIRM' | 'GOTO' | 'RETURN_HOME' | 'SET_POSE';
async function sendCommand(vehicleId: string, type: CommandType, extra: Record<string, unknown> = {}, okMsg?: string) {
  const res = await emitWithAck('vehicle_command', { vehicleId, type, ...extra });
  if (!res.ok) toast(`${veh(vehicleId)?.name ?? vehicleId}: ${res.error}`, 'error');
  else if (okMsg) toast(okMsg, 'ok');
  return res.ok;
}
const vname = (id: string) => veh(id)?.name ?? id;

export const pause = (id: string) => sendCommand(id, 'PAUSE', {}, `${vname(id)} に一時停止を送りました`);
export const resume = (id: string) => sendCommand(id, 'RESUME', {}, `${vname(id)} に再開を送りました`);
export const confirmLoad = (id: string) => sendCommand(id, 'CONFIRM', {}, `${vname(id)} に積み降ろし完了を送りました`);
export const askHome = (id: string) => sendCommand(id, 'RETURN_HOME', {}, `${vname(id)} をホームへ戻します`);

export function startMapMode(type: 'goto' | 'pose', vid: string) {
  S.mapMode = { type, vid };
  S.drawer = null;
  // 地図のない画面や、車両の詳細以外から押されたら、運行モニターの地図で指定する
  if (!window.location.hash.startsWith('#/vehicles/')) nav('/');
  emit();
}

export function cancelMapMode() {
  S.mapMode = null;
  emit();
}
export function setMapCursor(p: Pt) {
  if (!S.mapMode) return;
  S.mapMode.cursor = p;
  emit();
}
export function nearestWp(p: Pt, within = 0.7) {
  let best: (typeof WAYPOINTS)[number] | undefined;
  let bd = within;
  WAYPOINTS.forEach((w) => {
    const d = Math.hypot(w.x - p.x, w.y - p.y);
    if (d < bd) {
      bd = d;
      best = w;
    }
  });
  return best;
}
// 地点へ移動。地点なら名前で、地図の任意の場所なら座標で送る（どちらも仕様書の GOTO にある）
export function askGoto(vid: string, target: { name?: string; label?: string; x: number; y: number }) {
  S.mapMode = null;
  emit();
  if (!target.name && !isFree(target)) return toast('そこには移動できません（壁や棚の近く）', 'warn');
  const goal = target.name ?? `(${target.x.toFixed(2)}, ${target.y.toFixed(2)})`;
  const extra = target.name ? { target: target.name } : { x: round2(target.x), y: round2(target.y) };
  return sendCommand(vid, 'GOTO', extra, `${vname(vid)} を ${goal} へ移動します`);
}
const round2 = (n: number) => Math.round(n * 100) / 100;

export function mapModeClick(p: Pt) {
  const mm = S.mapMode;
  if (!mm) return;
  if (mm.type === 'goto') return askGoto(mm.vid, nearestWp(p) ?? p);
  // 現在地の設定：1回目で場所、2回目で向き
  if (!mm.p) {
    if (!isFree(p)) return toast('そこには置けません（壁や棚の近く）', 'warn');
    mm.p = p;
    emit();
    return;
  }
  const at = mm.p;
  const theta = Math.atan2(p.y - at.y, p.x - at.x);
  S.mapMode = null;
  emit();
  return sendCommand(mm.vid, 'SET_POSE', { x: round2(at.x), y: round2(at.y), theta: round2(theta) }, `${vname(mm.vid)} の現在地を設定しました`);
}

// ---------------------------------------------------------------
// タスク — 既存の REST API
// ---------------------------------------------------------------
type TaskInput = { title: string; start: string; target: string; priority: number; scheduledAt: number | null; autoAssign: boolean };
const toBody = (d: TaskInput) => ({
  title: d.title,
  startLocation: d.start,
  targetLocation: d.target,
  priority: d.priority,
  scheduledAt: d.scheduledAt ? new Date(d.scheduledAt).toISOString() : null,
  autoAssign: d.autoAssign,
});

// 作成したタスクを返す。失敗したら Error（画面にそのまま出す文言）を投げる
export async function createTask(d: TaskInput): Promise<Task> {
  try {
    const res = await api.post<ApiTask>('/tasks', toBody(d));
    const t = toTask(res.data);
    if (!task(t.id)) S.tasks.push(t);
    emit();
    return t;
  } catch (e) {
    throw new Error(errMsg(e, 'タスクの作成に失敗しました'), { cause: e });
  }
}

export async function updateTask(id: string, d: TaskInput) {
  try {
    await api.patch(`/tasks/${id}`, toBody(d));
    toast(`${task(id)?.no ?? id} を保存しました`, 'ok');
  } catch (e) {
    toast(errMsg(e, 'タスクの保存に失敗しました'), 'error');
  }
}

export async function startTask(tid: string, vid: string) {
  const t = task(tid);
  const v = veh(vid);
  if (!t || !v) return;
  try {
    await api.post('/tasks/assign', { taskId: tid, vehicleId: vid });
    toast(`${t.no} を ${v.name} に割り当てました`, 'ok');
    if (!S.mqtt) toast('車両との通信網につながっていないため、命令はまだ車両に届いていません', 'error');
  } catch (e) {
    toast(errMsg(e, '割り当てに失敗しました'), 'error');
  }
}

export function askCancel(tid: string) {
  const t = task(tid);
  if (!t) return;
  const running = isActive(t.status);
  const v = veh(t.vehicleId);
  openModal({
    kind: 'confirm',
    title: running ? 'タスクの中止' : 'タスクの取り消し',
    body: running
      ? `${t.no}「${t.title}」を中止します。${v?.name ?? '車両'}に中止の命令を送ります。`
      : `${t.no}「${t.title}」を取り消します。`,
    detail: running ? ['荷物を積んでいる場合は、車両のところまで行って荷物を確認してください。'] : undefined,
    ok: running ? '中止する' : '取り消す',
    danger: true,
    onOk: () => cancelTask(tid),
  });
}

export async function cancelTask(tid: string) {
  const t = task(tid);
  if (!t) return;
  const running = isActive(t.status);
  try {
    const res = await api.delete<{ warning?: string }>(`/tasks/${tid}`);
    toast(`${t.no} を${running ? '中止' : '取り消'}しました`, 'warn');
    if (res.data?.warning) toast(res.data.warning, 'error');
  } catch (e) {
    toast(errMsg(e, `${running ? '中止' : '取り消し'}に失敗しました`), 'error');
  }
}

// 再発行：失敗・取り消し済みのタスクと同じ中身の新しいタスクを、割り当て待ちで作る（DISPATCH-120）
export async function reissueTask(tid: string) {
  const t = task(tid);
  if (!t) return;
  try {
    await api.post(`/tasks/${tid}/reissue`);
    toast(`${t.no}「${t.title}」を再発行しました`, 'ok');
  } catch (e) {
    toast(errMsg(e, '再発行に失敗しました'), 'error');
  }
}

// 割り当て候補（モーダルで使う）。選べない車両には理由を付ける（DISPATCH-189）。
// おすすめは自動割り当て（DISPATCH-001）とそろえ、出発地からの直線距離が一番近い車両、同じなら電池の多い方（DISPATCH-160）
export function candidates(tid: string) {
  const t = task(tid);
  const s = wpByName(t?.start);
  const list = S.vehicles.map((v) => {
    let ng: string | null = null;
    if (!v.online) ng = '通信断';
    else if (v.status === 'ERROR') ng = '異常停止中';
    else if (v.taskId) ng = 'ほかのタスクを担当中';
    else if (v.mode === 'GOTO') ng = '移動中';
    else if ((v.battery ?? 0) < S.ops.battMin) ng = `電池が少ない（${S.ops.battMin}% 未満）`;
    const dist = s ? Math.hypot(v.x - s.x, v.y - s.y) : null;
    return { v, ng, dist };
  });
  const rec =
    list
      .filter((c) => !c.ng)
      .sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0) || (b.v.battery ?? 0) - (a.v.battery ?? 0))[0]?.v.id ?? null;
  return { list, rec };
}

// ---------------------------------------------------------------
// 設定（ユーザー）— APIが無いので未対応
// ---------------------------------------------------------------
// 追加・保存。password は、追加では初期パスワード、編集では再設定（空なら変えない）。
// 失敗したら Error（画面にそのまま出す文言）を投げる
export async function saveUser(d: { id?: string; name: string; email: string; role: Role; password?: string }) {
  const body = { username: d.name, email: d.email, role: d.role, ...(d.password ? { password: d.password } : {}) };
  try {
    if (d.id) await api.patch(`/users/${encodeURIComponent(d.id)}`, body);
    else await api.post('/users', body);
  } catch (e) {
    throw new Error(errMsg(e, d.id ? 'ユーザーの保存に失敗しました' : 'ユーザーの追加に失敗しました'), { cause: e });
  }
  await loadAccount();
  toast(d.id ? `${d.name} を保存しました${d.password ? '（パスワードを再設定しました）' : ''}` : `${d.name} を追加しました`, 'ok');
}

export function askDeleteUser(id: string) {
  const u = S.users.find((x) => x.id === id);
  if (!u) return;
  openModal({
    kind: 'confirm',
    title: `${u.name} を削除`,
    body: 'このユーザーを削除します。ログイン中なら、すぐにログイン画面に戻ります。',
    detail: ['作成したタスクは残ります（作成者は空欄になります）。', '元に戻せません。'],
    ok: '削除する',
    danger: true,
    onOk: () => deleteUser(id),
  });
}

async function deleteUser(id: string) {
  const u = S.users.find((x) => x.id === id);
  try {
    await api.delete(`/users/${encodeURIComponent(id)}`);
    await loadAccount();
    toast(`${u?.name ?? id} を削除しました`, 'warn');
  } catch (e) {
    toast(errMsg(e, 'ユーザーの削除に失敗しました'), 'error');
  }
}

// 自分のパスワードの変更。失敗したら Error（画面にそのまま出す文言）を投げる
export async function changePassword(currentPassword: string, newPassword: string) {
  try {
    await api.put('/me/password', { currentPassword, newPassword });
  } catch (e) {
    throw new Error(errMsg(e, 'パスワードの変更に失敗しました'), { cause: e });
  }
  toast('パスワードを変更しました', 'ok');
}

// ---------------------------------------------------------------
// 設定（車両）— POST / PATCH / DELETE /api/vehicles（ADMIN のみ）
// ---------------------------------------------------------------
// 成功したら true。失敗したら Error（画面にそのまま出す文言）を投げる
// cameraUrl・camera2Url は空なら「未登録」にする
export async function saveVehicle(d: { id: string; name: string; cameraUrl: string; camera2Url: string }, isNew: boolean) {
  const cams = { cameraUrl: d.cameraUrl || null, camera2Url: d.camera2Url || null };
  try {
    if (isNew) await api.post('/vehicles', { id: d.id, name: d.name, ...cams });
    else await api.patch(`/vehicles/${encodeURIComponent(d.id)}`, { name: d.name, ...cams });
  } catch (e) {
    throw new Error(errMsg(e, isNew ? '車両の登録に失敗しました' : '車両の保存に失敗しました'), { cause: e });
  }
  // 一覧の更新は vehicles:changed / vehicle:update で届くが、届く前に画面を合わせておく
  const v = veh(d.id);
  if (v) Object.assign(v, { name: d.name, camera: d.cameraUrl, camera2: d.camera2Url });
  else await loadVehicles().then(relink).catch(() => {});
  emit();
  toast(isNew ? `${d.name}（${d.id}）を登録しました` : `${d.name} を保存しました`, 'ok');
  return true;
}

export function askDeleteVehicle(id: string) {
  const v = veh(id);
  if (!v) return;
  openModal({
    kind: 'confirm',
    title: `${v.name}（${v.id}）を削除`,
    body: 'この車両を一覧から削除します。',
    // 記録は残す（FLEET-066）。文は FLEET-106 にそろえた（「登録を待っている車両」に戻ることは FLEET-121 を作ってから直す）
    detail: ['この車両の記録は残ります。', '割り当て済み・実行中のタスクがある車両は削除できません。', '車両がデータを送り続けている場合は、自動で再登録されます。'],
    ok: '削除する',
    danger: true,
    onOk: () => deleteVehicle(id),
  });
}

async function deleteVehicle(id: string) {
  const v = veh(id);
  try {
    await api.delete(`/vehicles/${encodeURIComponent(id)}`);
    S.vehicles = S.vehicles.filter((x) => x.id !== id);
    if (S.drawer?.type === 'vehicle' && S.drawer.id === id) S.drawer = null;
    emit();
    toast(`${v?.name ?? id} を削除しました`, 'warn');
  } catch (e) {
    toast(errMsg(e, '車両の削除に失敗しました'), 'error');
  }
}

// 【仮】テスト用：車両を手動でオンライン／オフラインにする（実機なしで画面の動きを確かめるため）
// POST /api/vehicles/:id/test-online。実機の確認ができるようになったら消す
export async function setTestOnline(id: string, online: boolean) {
  const v = veh(id);
  try {
    await api.post(`/vehicles/${encodeURIComponent(id)}/test-online`, { online });
    toast(`【テスト】${v?.name ?? id} を${online ? 'オンライン' : 'オフライン'}にしました`, online ? 'ok' : 'warn');
  } catch (e) {
    toast(errMsg(e, 'オンライン・オフラインの切り替えに失敗しました'), 'error');
  }
}

// ---------------------------------------------------------------
// 設定変更の申請 — /api/change-requests、/api/settings/direct
// 申請はすべての管理者に届き、承認した管理者がサインして変更する
// ---------------------------------------------------------------
interface ApiReq {
  id: string;
  settingKey: string;
  settingLabel: string;
  rank: number;
  currentValue: string;
  requestedValue: string;
  reason: string;
  effect: string | null;
  safetyRule: string | null;
  pledgedAt: string | null;
  status: ReqStatus;
  direct: boolean;
  requestedByUserId: string | null;
  requestedByName: string;
  appliedValue: string | null;
  appliedByName: string | null;
  signature: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reviews: { userId: string | null; reviewerName: string; decision: 'APPROVE' | 'REJECT'; comment: string | null; createdAt: string }[];
  approvals: number;
  approvalsNeeded: number;
}
const toReq = (a: ApiReq): ChangeRequest => ({
  id: a.id,
  key: a.settingKey,
  label: a.settingLabel,
  rank: (a.rank >= 3 ? 3 : a.rank <= 1 ? 1 : 2) as Rank,
  cur: a.currentValue,
  value: a.requestedValue,
  reason: a.reason,
  effect: a.effect ?? '',
  rule: a.safetyRule ?? '',
  pledgedAt: ms(a.pledgedAt),
  status: a.status,
  direct: a.direct,
  requester: a.requestedByName,
  requesterId: a.requestedByUserId,
  reviews: a.reviews.map((v) => ({ name: v.reviewerName, userId: v.userId, decision: v.decision, comment: v.comment ?? '', at: ms(v.createdAt) ?? 0 })),
  approvals: a.approvals,
  approvalsNeeded: a.approvalsNeeded,
  appliedValue: a.appliedValue,
  appliedBy: a.appliedByName,
  signature: a.signature,
  appliedAt: ms(a.appliedAt),
  at: ms(a.createdAt) ?? 0,
  updatedAt: ms(a.updatedAt) ?? 0,
});

async function loadRequests() {
  const res = await api.get<ApiReq[]>('/change-requests');
  S.requests = res.data.map(toReq); // 運行管理システムが並べた順のまま（SETTINGS-102）
}
interface ApiOpenReq {
  settingKey: string;
  settingLabel: string;
  status: ReqStatus;
  requestedByName: string;
  createdAt: string;
}
async function loadOpenReqs() {
  const res = await api.get<ApiOpenReq[]>('/change-requests/open');
  S.openReqs = res.data.map((a) => ({ key: a.settingKey, label: a.settingLabel, status: a.status, requester: a.requestedByName, at: ms(a.createdAt) ?? 0 }));
}
async function reloadRequests() {
  try {
    await Promise.all([loadRequests(), loadOpenReqs(), loadWaiting()]);
    emit();
  } catch (e) {
    console.error('申請の取得に失敗しました:', e);
  }
}

// ---------------------------------------------------------------
// 対応を待つ申請の件数と、申請のお知らせ（運行管理システムが、利用者ごとに数え・残す。SETTINGS-077・091・092・115）
// ---------------------------------------------------------------
async function loadWaiting() {
  S.waiting = S.user.role === 'ADMIN' ? (await api.get<{ count: number }>('/change-requests/waiting-count')).data.count : 0;
}

interface ApiNotice {
  id: string;
  kind: 'REJECTED' | 'APPLIED';
  requestId: string;
  settingKey: string;
  settingLabel: string;
  before: string;
  after: string;
  by: string;
  comment: string | null;
  createdAt: string;
}
const toNotice = (a: ApiNotice): SettingNotice => ({
  id: a.id,
  kind: a.kind,
  requestId: a.requestId,
  key: a.settingKey,
  label: a.settingLabel,
  before: a.before,
  after: a.after,
  by: a.by,
  comment: a.comment,
  at: ms(a.createdAt) ?? 0,
});

async function loadNotices() {
  try {
    S.notices = (await api.get<ApiNotice[]>('/notices')).data.map(toNotice);
    emit();
  } catch (e) {
    console.error('お知らせの取得に失敗しました:', e);
  }
}

/** お知らせに読んだ印を付ける（一覧から外す）。運行管理システムに残すので、ほかの端末でも読んだことになる */
export async function markNoticesRead(ids: string[]) {
  if (!ids.length) return;
  S.notices = S.notices.filter((n) => !ids.includes(n.id));
  emit();
  try {
    await api.post('/notices/read', { ids });
  } catch (e) {
    console.error('お知らせを既読にできませんでした:', e);
  }
}

// 申請の操作の共通部分。成功したら一覧を差し替えて、結果を返す
async function reqAction(call: () => Promise<{ data: ApiReq }>, okMsg: string, failMsg: string): Promise<ChangeRequest | null> {
  try {
    const r = toReq((await call()).data);
    const i = S.requests.findIndex((x) => x.id === r.id);
    if (i >= 0) S.requests[i] = r;
    else S.requests.unshift(r);
    S.requests = orderReqs(S.requests); // 一覧の並びを保つ（SETTINGS-102）
    emit();
    toast(okMsg, 'ok');
    return r;
  } catch (e) {
    toast(errMsg(e, failMsg), 'error');
    return null;
  }
}

/** pledges は、同意した誓約の文（運行管理システムが申請に残す。SETTINGS-071） */
export type RequestInput = { key: string; value: string; reason: string; effect: string; safetyRule: string; pledges: string[] };
export const submitChangeRequest = (d: RequestInput) =>
  reqAction(() => api.post<ApiReq>('/change-requests', d), '申請を送信しました。すべての管理者に通知されます', '申請の送信に失敗しました');

export const reviewRequest = (id: string, decision: 'APPROVE' | 'REJECT', comment: string) =>
  reqAction(
    () => api.post<ApiReq>(`/change-requests/${id}/review`, { decision, comment }),
    decision === 'APPROVE' ? '承認しました' : '不承認にしました。申請者に通知されます',
    '承認・不承認の処理に失敗しました',
  );

export const withdrawRequest = (id: string) => reqAction(() => api.post<ApiReq>(`/change-requests/${id}/withdraw`), '申請を取り下げました', '申請の取り下げに失敗しました');

/** 取り下げる前に確かめを求め、確かめたときだけ取り下げる（やめたら承認待ち・変更待ちのまま。SETTINGS-098） */
export function askWithdrawRequest(id: string) {
  const r = S.requests.find((x) => x.id === id);
  if (!r) return;
  openModal({
    kind: 'confirm',
    title: '申請を取り下げる',
    body: `「${r.label}」を ${fmtSetting(r.key, r.value)} にする申請を取り下げます。`,
    detail: ['それまでの承認・不承認の記録は残ります。', '取り下げたあと、同じ項目をまた申請できます。', '元に戻せません。'],
    ok: '取り下げる',
    danger: true,
    onOk: () => void withdrawRequest(id),
  });
}

export async function applyRequest(id: string, signature: string) {
  const r = await reqAction(() => api.post<ApiReq>(`/change-requests/${id}/apply`, { signature }), '設定を変更しました。変更の記録が残り、関係者に通知されます', '設定の変更に失敗しました');
  if (r) await loadSettings().then(emit, () => undefined);
  return r;
}

export async function directChange(d: { key: string; value: string; reason: string; signature: string }) {
  const r = await reqAction(() => api.post<ApiReq>('/settings/direct', d), '設定を変更しました。変更の記録が残り、管理者に通知されます', '設定の変更に失敗しました');
  if (r) await loadSettings().then(emit, () => undefined);
  return r;
}

// 【仮】デモ中だけ：ほかの管理者が承認したことにする（1人でも2人承認の流れを試せるように）
export const demoApproveAs = (id: string) => reqAction(() => api.post<ApiReq>(`/change-requests/${id}/demo-approve`), '他の管理者として承認しました（デモ）', '承認に失敗しました');

// ---------------------------------------------------------------
// 申請の通知。対応が必要なもの（承認待ち・変更待ち）は申請の状態から作り、対応するまで出し続ける。
// 結果（不承認・変更済み）は、運行管理システムが残したお知らせ（S.notices）から作り、読むと消える
// ---------------------------------------------------------------
export type ReqNote = { key: string; noticeId?: string; text: string; at: number; tone: 'amber' | 'blue' | 'red' | 'green'; link: string; read: boolean; action: boolean };

export function reqNotes(): ReqNote[] {
  const me = S.user.id;
  const admin = S.user.role === 'ADMIN';
  const out: ReqNote[] = [];
  if (admin) {
    for (const r of S.requests) {
      const ok = approvalsOf(r);
      const count = `承認 ${r.approvals}/${r.approvalsNeeded}`; // 運行管理システムが数える（SETTINGS-090）
      const action = (tone: ReqNote['tone'], text: string, at: number) =>
        out.push({ key: `${r.id}:${r.status}`, text, at, tone, link: `/settings/approvals/${r.id}`, action: true, read: false });
      // 本人かどうかは利用者 ID で見る（名前は変えられるため。SETTINGS-097）
      if (r.status === 'PENDING' && r.requesterId !== me && !r.reviews.some((v) => v.userId === me)) {
        action('amber', `承認待ち：${r.label}（${r.requester} さん・${count}）`, r.at);
      } else if (r.status === 'APPROVED' && ok.some((v) => v.userId === me)) {
        action('blue', `変更待ち：${r.label} を ${fmtSetting(r.key, r.value)} に変更してください`, r.updatedAt);
      }
    }
  }
  for (const n of S.notices) {
    const base = { key: `notice:${n.id}`, noticeId: n.id, at: n.at, read: false, action: false };
    if (n.kind === 'REJECTED') {
      // 不承認は、「お知らせ」を受け取らない設定でも出す（SETTINGS-091）
      out.push({ ...base, tone: 'red', text: `不承認：${n.label}（${n.by}「${n.comment ?? ''}」）`, link: '/settings/request' });
    } else if (S.notify.INFO) {
      out.push({ ...base, tone: 'green', text: `変更済み：${n.label} ${fmtSetting(n.key, n.before)} → ${fmtSetting(n.key, n.after)}（変更：${n.by}）`, link: admin ? '/settings/approvals' : '/settings' });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** 結果のお知らせ（不承認・変更済み）に読んだ印を付ける */
export function markReqRead(notes: ReqNote[]) {
  void markNoticesRead(notes.flatMap((n) => (n.noticeId ? [n.noticeId] : [])));
}

// ---------------------------------------------------------------
// 異常のときの音（音のファイルは使わず、ブラウザで鳴らす）
// ---------------------------------------------------------------
let audioCtx: AudioContext | null = null;
let lastAlarm = 0;
export function playAlarm(force = false) {
  const t = now();
  if (!force && t - lastAlarm < 3000) return; // 続けて届いても3秒に1回まで
  lastAlarm = t;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const ctx = audioCtx;
    // ピッ・ピッ・ピッ（880Hz を3回）
    [0, 0.25, 0.5].forEach((d) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 880;
      const st = ctx.currentTime + d;
      gain.gain.setValueAtTime(0.0001, st);
      gain.gain.exponentialRampToValueAtTime(0.15, st + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, st + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(st);
      osc.stop(st + 0.2);
    });
  } catch {
    /* 音を鳴らせない環境では何もしない */
  }
}
