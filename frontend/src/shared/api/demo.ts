// 【仮】デモモード：実機がなくても画面の動きを確かめるための、ブラウザ内だけで動く偽のサーバー。
// api.ts と socket.ts の入口で実サーバーの代わりに呼ばれるので、デモ中はサーバー・DB・MQTT へ何も送らない。
// データはメモリにあるだけで、再読み込みやデモの切り替えで最初に戻る。
// 実機で確認できるようになったら、このファイルと【仮】の付いた呼び出しを消す。
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { CHANGE_PLEDGES, needApprovals, pathLen, SETTING_ITEMS, settingItem, type Level, type Phase, type Pt, type ReqStatus, type TStatus, type VStatus } from '../store/data';
import { DEFAULT_MAP_ID, mapApi } from '../store/map';
import { valueError } from '../store/settingValue';

const TICK_MS = 200;
const SPEED = 0.8; // m/s（実機より速め。見ていて分かるように）
const TURN_SPEED = 2.5; // rad/s
const WAIT_SEC = 5; // 荷積み・荷降ろしにかかる秒数
const DRAIN_PER_SEC = 0.1; // 走行中に減るバッテリー（%）
const CHARGE_PER_SEC = 0.5; // 充電中に増えるバッテリー（%）

// デモの車両は、表示中の地図に関係なく demo_map の上で動かす（4号機だけ warehouse_b にいることにして、複数の地図の表示を試せるようにする）
const DEMO_MAP = mapApi(DEFAULT_MAP_ID);
const { isFree, planRoute, wpByName } = DEMO_MAP;

type DemoVehicle = {
  id: string;
  name: string;
  mapId: string;
  cameraUrl?: string | null; // デモには映像がないので、登録しても映らない
  camera2Url?: string | null;
  status: VStatus;
  prevStatus: VStatus;
  x: number;
  y: number;
  theta: number;
  battery: number;
  speed: number;
  paused: boolean;
  route: Pt[];
  routeTotal: number;
  goal: string | null;
  mode: 'IDLE' | 'TASK' | 'GOTO';
  phase: Phase | null;
  wait: number;
  taskId: string | null;
  lastHb: number;
  manual: { linear: number; angular: number; until: number } | null; // 手動操縦中（until を過ぎたら止まる）
};
type DemoHistory = { status: TStatus; note: string; timestamp: string };
type DemoTask = {
  id: string;
  title: string;
  status: TStatus;
  priority: number;
  assignedVehicleId: string | null;
  startLocation: string;
  targetLocation: string;
  scheduledAt: string | null;
  autoAssign: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  createdByUser: { username: string };
  progress: number | null;
  histories: DemoHistory[];
  reissuedFrom?: string; // 再発行で作ったタスクなら、元のタスクの ID（同じタスクからの再発行は1回だけ）
};
type DemoLog = { id: string; vehicleId: string | null; level: Level; message: string; details: Record<string, unknown> | null; timestamp: string };

// ---------------------------------------------------------------
// 切り替えとイベント（画面側は Socket.IO と同じ名前で受け取る）
// ---------------------------------------------------------------
let enabled = false;
let timer: ReturnType<typeof setInterval> | null = null;
let lastTick = 0;
let tickCount = 0;

const handlers = new Map<string, Set<(payload: unknown) => void>>();
export function demoOn<T>(event: string, fn: (payload: T) => void) {
  const set = handlers.get(event) ?? new Set();
  set.add((payload) => fn(payload as T));
  handlers.set(event, set);
}
const fire = (event: string, payload?: unknown) => handlers.get(event)?.forEach((f) => f(payload));

export const isDemo = () => enabled;

export function setDemoEnabled(on: boolean) {
  enabled = on;
  if (timer) clearInterval(timer);
  timer = null;
  if (!on) return;
  resetDemo();
  lastTick = Date.now();
  timer = setInterval(tick, TICK_MS);
}

// ---------------------------------------------------------------
// デモのデータ
// ---------------------------------------------------------------
let vehicles: DemoVehicle[] = [];
let tasks: DemoTask[] = [];
let logs: DemoLog[] = [];
let ops = { battWarn: 30, battMin: 20 };
let logSeq = 1;
let taskSeq = 1;

const iso = (t = Date.now()) => new Date(t).toISOString();
const wpPt = (name: string): Pt => {
  const w = wpByName(name);
  return w ? { x: w.x, y: w.y } : { x: 1.5, y: 5 };
};

function makeVehicle(id: string, name: string, at: string, status: VStatus, battery: number, mapId = DEFAULT_MAP_ID): DemoVehicle {
  const w = mapApi(mapId).wpByName(at);
  const p = mapId === DEFAULT_MAP_ID || !w ? wpPt(at) : { x: w.x, y: w.y };
  return { id, name, mapId, status, prevStatus: status, x: p.x, y: p.y, theta: 0, battery, speed: 0, paused: false, route: [], routeTotal: 1, goal: null, mode: 'IDLE', phase: null, wait: 0, taskId: null, lastHb: Date.now(), manual: null };
}
function makeTask(title: string, start: string, target: string, priority: number, createdAt = Date.now()): DemoTask {
  return {
    id: `demo-${String(taskSeq++).padStart(3, '0')}`,
    title,
    status: 'PENDING',
    priority,
    assignedVehicleId: null,
    startLocation: start,
    targetLocation: target,
    scheduledAt: null,
    autoAssign: true,
    startedAt: null,
    completedAt: null,
    createdAt: iso(createdAt),
    createdByUser: { username: 'demo' },
    progress: null,
    histories: [{ status: 'PENDING', note: 'タスクを作りました（操作: demo）', timestamp: iso(createdAt) }],
  };
}
// 一覧の ?view=active・?view=done を、運行管理システム（backend の taskQueries.ts）にならって絞る。
// デモの取り消しは終わった日時を入れないので、そのときは最後の履歴の日時で並べる
const OPEN: TStatus[] = ['PENDING', 'ASSIGNED', 'IN_PROGRESS'];
const finishedAt = (t: DemoTask) => t.completedAt ?? t.histories[0]?.timestamp ?? '';
function listTasks(view: unknown): DemoTask[] {
  if (view === 'active') return tasks.filter((t) => OPEN.includes(t.status));
  if (view === 'done') {
    return tasks
      .filter((t) => !OPEN.includes(t.status))
      .sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)))
      .slice(0, 100);
  }
  return tasks;
}
function setTaskStatus(t: DemoTask, status: TStatus, note: string) {
  t.status = status;
  t.histories.unshift({ status, note, timestamp: iso() });
}
function addLog(vehicleId: string | null, level: Level, message: string, details: Record<string, unknown> | null = null, at = Date.now(), silent = false) {
  const log: DemoLog = { id: String(logSeq++), vehicleId, level, message, details, timestamp: iso(at) };
  logs.unshift(log);
  if (logs.length > 2000) logs.length = 2000;
  if (!silent) fire('log:new', log);
}

// 最初の状態。走っている車両・充電中・電池不足・オフラインを1台ずつ
export function resetDemo() {
  taskSeq = 1;
  logSeq = 1;
  logs = [];
  manualSessions.clear();
  ops = { battWarn: 30, battMin: 20 };
  resetRequests();
  const t = Date.now();
  vehicles = [
    makeVehicle('AGV-91', 'デモ1号機', 'Dock-A', 'RUNNING', 84),
    makeVehicle('AGV-92', 'デモ2号機', 'Home', 'CHARGING', 62),
    makeVehicle('AGV-93', 'デモ3号機', 'Station-2', 'IDLE', 15),
    makeVehicle('AGV-94', 'デモ4号機', 'Home', 'OFFLINE', 48, 'warehouse_b'),
  ];
  const done = makeTask('棚A13へ補充（完了済み）', 'Dock-B', 'A13', 1, t - 3600_000);
  done.assignedVehicleId = 'AGV-93';
  done.startedAt = iso(t - 3500_000);
  done.completedAt = iso(t - 3300_000);
  done.progress = 100;
  done.status = 'COMPLETED';
  done.histories.unshift({ status: 'COMPLETED', note: 'タスクが完了しました', timestamp: done.completedAt });

  const running = makeTask('入荷口Aから作業場3へ搬送', 'Dock-A', 'Station-3', 2, t - 60_000);
  const pending1 = makeTask('入荷口Bから作業場1へ搬送', 'Dock-B', 'Station-1', 1, t - 30_000);
  const pending2 = makeTask('棚A13から作業場2へ搬送', 'A13', 'Station-2', 0, t - 10_000);
  tasks = [pending2, pending1, running, done];

  addLog('AGV-93', 'INFO', `${done.id} が完了しました`, null, t - 3300_000, true);
  addLog('AGV-94', 'WARN', '定期報告が5秒以上届かないため、オフラインにしました', null, t - 600_000, true);
  addLog('AGV-93', 'WARN', 'バッテリーの残量が少なくなっています', null, t - 120_000, true);
  addLog(null, 'INFO', 'デモモードを開始しました', null, t, true);

  // 1号機は積み込みを終えて、作業場3へ向かうところから始める
  const v = vehicles[0];
  running.assignedVehicleId = v.id;
  running.startedAt = iso(t - 30_000);
  setTaskStatus(running, 'ASSIGNED', `${v.name} に割り当てました`);
  setTaskStatus(running, 'IN_PROGRESS', '車両が出発地に到着しました');
  v.taskId = running.id;
  v.mode = 'TASK';
  startRoute(v, wpPt(running.targetLocation), running.targetLocation, 'TO_TARGET');
  fire('vehicles:changed');
  fire('tasks:changed');
}

// ---------------------------------------------------------------
// シミュレーション
// ---------------------------------------------------------------
const normAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const taskOf = (v: DemoVehicle) => tasks.find((t) => t.id === v.taskId);
const clampProgress = (n: number) => Math.round(Math.min(100, Math.max(0, n)));

// 壁を避けた経路で走り出す。経路が見つからなければ、まっすぐ向かう（そのときは false）
function startRoute(v: DemoVehicle, to: Pt, goal: string, phase: Phase | null) {
  const planned = planRoute(v, to);
  v.route = planned ?? [{ x: v.x, y: v.y }, { x: to.x, y: to.y }];
  v.routeTotal = Math.max(pathLen(v.route), 0.01);
  v.goal = goal;
  v.phase = phase;
  v.wait = 0;
  v.status = 'RUNNING';
  return !!planned;
}

function finishMove(v: DemoVehicle) {
  v.route = [];
  v.speed = 0;
  if (v.mode === 'GOTO') {
    const home = v.goal === 'Home';
    addLog(v.id, 'INFO', `${v.goal} に到着しました`);
    v.mode = 'IDLE';
    v.goal = null;
    v.status = home ? 'CHARGING' : 'IDLE';
    return;
  }
  const t = taskOf(v);
  if (!t) {
    v.status = 'IDLE';
    return;
  }
  if (v.phase === 'TO_START') {
    t.startedAt = iso();
    setTaskStatus(t, 'IN_PROGRESS', '車両が出発地に到着しました');
    addLog(v.id, 'INFO', `${t.id}: 出発地 ${t.startLocation} に到着し、荷積みを始めました`);
    v.phase = 'LOADING';
    v.wait = WAIT_SEC;
    fire('tasks:changed');
  } else if (v.phase === 'TO_TARGET') {
    addLog(v.id, 'INFO', `${t.id}: 目的地 ${t.targetLocation} に到着し、荷降ろしを始めました`);
    v.phase = 'UNLOADING';
    v.wait = WAIT_SEC;
  }
}

function finishWait(v: DemoVehicle) {
  const t = taskOf(v);
  v.wait = 0;
  if (!t) return;
  if (v.phase === 'LOADING') {
    startRoute(v, wpPt(t.targetLocation), t.targetLocation, 'TO_TARGET');
  } else if (v.phase === 'UNLOADING') {
    t.completedAt = iso();
    t.progress = 100;
    setTaskStatus(t, 'COMPLETED', 'タスクが完了しました');
    addLog(v.id, 'INFO', `${t.id} が完了しました`);
    clearVehicleTask(v);
    fire('tasks:changed');
  }
}

function clearVehicleTask(v: DemoVehicle) {
  v.taskId = null;
  v.mode = 'IDLE';
  v.phase = null;
  v.route = [];
  v.goal = null;
  v.wait = 0;
  v.paused = false;
  v.speed = 0;
  if (v.status === 'RUNNING') v.status = 'IDLE';
}

function moveAlongRoute(v: DemoVehicle, dt: number) {
  const target = v.route[1];
  const dx = target.x - v.x;
  const dy = target.y - v.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.01) {
    v.route.shift();
    return;
  }
  // まず行きたい方向を向いてから進む（地図の矢印が曲がるのが見えるように）
  const diff = normAngle(Math.atan2(dy, dx) - v.theta);
  const turn = TURN_SPEED * dt;
  v.theta = normAngle(Math.abs(diff) <= turn ? v.theta + diff : v.theta + Math.sign(diff) * turn);
  if (Math.abs(diff) > 0.35) {
    v.speed = 0;
    return;
  }
  const step = SPEED * dt;
  v.speed = SPEED;
  v.battery = Math.max(0, v.battery - DRAIN_PER_SEC * dt);
  if (step >= dist) {
    v.x = target.x;
    v.y = target.y;
    v.route.shift();
  } else {
    v.x += (dx / dist) * step;
    v.y += (dy / dist) * step;
  }
  v.route[0] = { x: v.x, y: v.y };
}

function updateProgress(v: DemoVehicle) {
  const t = taskOf(v);
  if (!t) return;
  const moved = v.route.length > 1 ? 1 - pathLen(v.route) / v.routeTotal : 1;
  const waited = 1 - v.wait / WAIT_SEC;
  if (v.phase === 'TO_START') t.progress = clampProgress(25 * moved);
  else if (v.phase === 'LOADING') t.progress = clampProgress(25 + 15 * waited);
  else if (v.phase === 'TO_TARGET') t.progress = clampProgress(40 + 45 * moved);
  else if (v.phase === 'UNLOADING') t.progress = clampProgress(85 + 15 * waited);
}

function sendUpdate(v: DemoVehicle) {
  v.lastHb = Date.now();
  // 障害物までの距離：地図の壁・棚までを測る（本物は LiDAR と超音波。超音波は 2 m まで）
  const scan8 = mapApi(v.mapId).scan8At(v, v.theta); // その車両がいる地図で測る
  const usFront = scan8[0] != null && scan8[0] <= 2 ? scan8[0] : null;
  fire('vehicle:update', {
    id: v.id,
    name: v.name,
    currentMapId: v.mapId,
    status: v.status,
    batteryLevel: Math.round(v.battery * 10) / 10,
    currentX: v.x,
    currentY: v.y,
    currentTheta: v.theta,
    telemetry: {
      speed: v.speed,
      locQuality: 0.97,
      piTemp: 47 + Math.sin(Date.now() / 20000) * 2,
      esp32: true,
      lidarHz: 10,
      vbat: 6.4 + v.battery * 0.018,
      scan8,
      usFront,
      phase: v.phase ?? '',
      goal: v.goal ?? '',
      // 本物の PC1 と同じ mode（docs/agv_protocol.md 2-2）
      mode: v.manual ? 'MANUAL' : v.paused ? 'PAUSED' : v.wait > 0 ? 'WAIT' : v.route.length > 1 ? 'NAV' : 'IDLE',
      note: '',
    },
    demo: { paused: v.paused, route: v.route.map((p) => ({ ...p })), routeTotal: v.routeTotal, mode: v.mode, wait: v.wait, progress: taskOf(v)?.progress ?? null },
  });
}

// 手動操縦：届いた速度で動かす。棚・壁にぶつかる手前では進まない。指示が途切れたら止まる
// ログは「操縦を始める」〜「操縦をやめる」の開始と終了だけ（キーを押す・離すたびには残さない）
const MANUAL_TIMEOUT_MS = 600;
const manualSessions = new Set<string>(); // 操縦中（始めてから、やめるまで）の車両ID
// 車両を止める（操縦は続いている。ログは残さない）
function stopManual(v: DemoVehicle) {
  if (!v.manual) return;
  v.manual = null;
  v.speed = 0;
  if (v.status === 'RUNNING') v.status = 'IDLE';
}
function beginManual(v: DemoVehicle) {
  if (manualSessions.has(v.id)) return;
  manualSessions.add(v.id);
  addLog(v.id, 'INFO', '手動操縦を開始しました');
}
// 車両を止めて、操縦を終わりにする
function endManual(v: DemoVehicle, reason?: string) {
  stopManual(v);
  if (!manualSessions.delete(v.id)) return;
  addLog(v.id, 'INFO', `手動操縦を終了しました${reason ? `（${reason}）` : ''}`);
}
function driveManually(v: DemoVehicle, dt: number) {
  const m = v.manual!;
  if (Date.now() > m.until) return stopManual(v); // 指示が途切れた
  // TT-02 は車なので、前後に動いているときだけ曲がれる（その場では回れない）
  if (m.linear !== 0) v.theta = normAngle(v.theta + m.angular * dt * Math.sign(m.linear));
  const next = { x: v.x + Math.cos(v.theta) * m.linear * dt, y: v.y + Math.sin(v.theta) * m.linear * dt };
  if (m.linear !== 0 && isFree(next)) {
    v.x = next.x;
    v.y = next.y;
    v.speed = Math.abs(m.linear);
    v.battery = Math.max(0, v.battery - DRAIN_PER_SEC * dt);
  } else {
    v.speed = 0;
  }
}

function tick() {
  const t = Date.now();
  const dt = Math.min((t - lastTick) / 1000, 1); // 裏のタブでタイマーが遅れても、飛びすぎないように
  lastTick = t;
  tickCount++;
  for (const v of vehicles) {
    if (v.status === 'OFFLINE') continue;
    let busy = false;
    if (v.status !== 'ERROR') {
      if (v.status === 'CHARGING') {
        v.battery = Math.min(100, v.battery + CHARGE_PER_SEC * dt);
        if (v.battery >= 100) v.status = 'IDLE';
      }
      if (!v.paused && v.route.length > 1) {
        busy = true;
        moveAlongRoute(v, dt);
        if (v.route.length <= 1) finishMove(v);
      } else if (!v.paused && v.wait > 0) {
        busy = true;
        v.wait -= dt;
        if (v.wait <= 0) finishWait(v);
      } else if (v.manual) {
        busy = true;
        driveManually(v, dt);
      } else {
        v.speed = 0;
      }
      updateProgress(v);
    }
    if (busy || tickCount % 5 === 0) sendUpdate(v);
  }
  if (tickCount % 15 === 0) autoDispatch(); // 3 秒ごと（サーバーの見回りと同じ）
}

// ---------------------------------------------------------------
// 自動割り当て（backend/src/dispatch/autoDispatchPlan.ts と同じ決め方を短くしたもの）
// ---------------------------------------------------------------
let autoNotes = new Map<string, string>();
function autoDispatch() {
  const before = JSON.stringify([...autoNotes]);
  autoNotes = new Map();
  if (allValues().autoDispatch === 'ON') {
    const now = Date.now();
    const sched = (t: DemoTask) => (t.scheduledAt ? Date.parse(t.scheduledAt) : Infinity);
    const pending = tasks
      .filter((t) => t.status === 'PENDING' && t.autoAssign)
      .sort((a, b) => b.priority - a.priority || sched(a) - sched(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const used = new Set<string>();
    for (const t of pending) {
      if (sched(t) > now) {
        autoNotes.set(t.id, '予定日時になったら割り当てます');
        continue;
      }
      if (!wpByName(t.startLocation) || !wpByName(t.targetLocation)) {
        autoNotes.set(t.id, `${wpByName(t.startLocation) ? '目的地' : '出発地'}が地図 ${DEFAULT_MAP_ID} にありません`);
        continue;
      }
      const s = wpPt(t.startLocation);
      const free = vehicles.filter(
        (v) =>
          !used.has(v.id) &&
          v.mapId === DEFAULT_MAP_ID &&
          (v.status === 'IDLE' || (v.status === 'CHARGING' && v.battery >= ops.battWarn)) &&
          !v.taskId &&
          v.mode !== 'GOTO' &&
          !v.manual &&
          v.battery >= ops.battMin,
      );
      const dist = (v: DemoVehicle) => Math.hypot(v.x - s.x, v.y - s.y);
      const best = free.sort((a, b) => dist(a) - dist(b) || b.battery - a.battery)[0];
      if (!best) {
        autoNotes.set(t.id, '空いている車両がありません');
        continue;
      }
      const r = assignTask({ taskId: t.id, vehicleId: best.id }, `自動割り当て: ${best.name} に割り当てました（${t.startLocation} まで約 ${dist(best).toFixed(1)} m、電池 ${Math.round(best.battery)}%）`);
      if (r.status >= 400) {
        autoNotes.set(t.id, '割り当てを決め直しています'); // その車両は使わずに、次の回で決め直す
        continue;
      }
      used.add(best.id);
    }
  }
  if (JSON.stringify([...autoNotes]) !== before) fire('tasks:changed');
}

// ---------------------------------------------------------------
// 車両への命令（今は実機向けの命令が無いので、デモのときだけ動く）。問題があれば理由を返す
// ---------------------------------------------------------------
const need = (id: string) => vehicles.find((x) => x.id === id);
function whyNotMove(v: DemoVehicle | undefined) {
  if (!v) return '車両が見つかりません';
  if (v.status === 'OFFLINE') return '通信断の車両は操作できません';
  if (v.status === 'ERROR') return '異常停止中の車両は操作できません。先に緊急状態を解除してください';
  if (v.taskId) return 'タスクを実行中です。先にタスクを中止してください';
  return null;
}

export const demoCommand = {
  pause(id: string) {
    const v = need(id);
    if (!v || v.status !== 'RUNNING') return '動いていない車両は一時停止できません';
    v.paused = true;
    v.speed = 0;
    addLog(v.id, 'INFO', '一時停止しました');
    sendUpdate(v);
    return null;
  },
  resume(id: string) {
    const v = need(id);
    if (!v || !v.paused) return '一時停止していません';
    v.paused = false;
    addLog(v.id, 'INFO', '再開しました');
    sendUpdate(v);
    return null;
  },
  confirmLoad(id: string) {
    const v = need(id);
    if (!v || v.wait <= 0) return '荷積み・荷降ろしの最中ではありません';
    v.wait = 0.01;
    return null;
  },
  goto(id: string, to: Pt, goal: string) {
    const v = need(id);
    const ng = whyNotMove(v);
    if (ng || !v) return ng;
    if (!isFree(to)) return 'そこには移動できません（壁や棚の近く）';
    if (!planRoute(v, to)) return 'そこまでの経路が見つかりません';
    v.mode = 'GOTO';
    v.paused = false;
    startRoute(v, to, goal, null);
    addLog(v.id, 'INFO', `${goal} への移動を始めました`);
    sendUpdate(v);
    return null;
  },
  setPose(id: string, p: Pt, theta: number) {
    const v = need(id);
    if (!v) return '車両が見つかりません';
    if (v.status === 'OFFLINE') return '通信断の車両は操作できません';
    if (v.status === 'ERROR') return '異常停止中の車両は操作できません。先に緊急状態を解除してください';
    // タスク・移動の途中は、一時停止中だけ受け付ける（REMOTE-080・081）。手動操縦中でも受け付ける
    if (v.taskId && !v.paused) return 'タスクを実行中です。先に一時停止してください';
    if (v.mode === 'GOTO' && !v.paused) return '移動中は現在地を設定できません。先に一時停止してください';
    v.x = p.x;
    v.y = p.y;
    v.theta = theta;
    // 車両と同じに、新しい位置から行き先までの経路を引き直す
    if (v.route.length > 1) {
      const to = v.route[v.route.length - 1];
      v.route = planRoute(v, to) ?? [{ x: v.x, y: v.y }, { x: to.x, y: to.y }];
      v.routeTotal = Math.max(v.routeTotal, pathLen(v.route), 0.01);
    }
    addLog(v.id, 'INFO', `現在地を設定しました（x ${p.x.toFixed(2)} / y ${p.y.toFixed(2)}）`);
    sendUpdate(v);
    return null;
  },
};

// ---------------------------------------------------------------
// Socket.IO の代わり（緊急停止・解除）
// ---------------------------------------------------------------
const HELD_NOTE = '移動は一時停止のままです。周りを確認してから「▶ 再開」を押すと、続きを走ります';
export function demoAck(event: string, data: unknown): { ok: boolean; error?: string; note?: string } {
  const id = (data as { vehicleId?: string } | null)?.vehicleId;
  const v = vehicles.find((x) => x.id === id);
  if (!v) return { ok: false, error: '車両が見つかりません' };
  // 運行操作（実機では backend が docs/agv_protocol.md 2-1 の形で送るもの）
  if (event === 'vehicle_command') {
    const d = data as { type?: string; target?: string; x?: number; y?: number; theta?: number };
    const at = (x: unknown, y: unknown) => (typeof x === 'number' && typeof y === 'number' ? { x, y } : null);
    let err: string | null;
    switch (d.type) {
      case 'PAUSE':
        err = demoCommand.pause(v.id);
        break;
      case 'RESUME':
        err = demoCommand.resume(v.id);
        break;
      case 'CONFIRM':
        err = demoCommand.confirmLoad(v.id);
        break;
      case 'RETURN_HOME': {
        const home = wpByName('Home');
        err = home ? demoCommand.goto(v.id, home, home.name) : 'ホーム（Home）の地点がありません';
        break;
      }
      case 'GOTO': {
        const w = wpByName(d.target);
        const p = w ?? at(d.x, d.y);
        err = p ? demoCommand.goto(v.id, p, w?.name ?? `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`) : '移動先が指定されていません';
        break;
      }
      case 'SET_POSE': {
        const p = at(d.x, d.y);
        err = p && typeof d.theta === 'number' ? demoCommand.setPose(v.id, p, d.theta) : '現在地の指定が正しくありません';
        break;
      }
      default:
        err = '命令の種類が正しくありません';
    }
    return err ? { ok: false, error: err } : { ok: true };
  }
  if (event === 'manual_drive_start') {
    const ng = whyNotMove(v) ?? (v.mode === 'GOTO' ? '地点へ移動中は操縦できません' : null);
    if (ng) return { ok: false, error: ng };
    beginManual(v);
    return { ok: true };
  }
  if (event === 'manual_drive_end') {
    endManual(v);
    sendUpdate(v);
    return { ok: true };
  }
  if (event === 'manual_drive') {
    const d = data as { linear?: number; angular?: number };
    const linear = Math.max(-0.3, Math.min(0.3, Number(d.linear) || 0));
    const angular = Math.max(-1, Math.min(1, Number(d.angular) || 0));
    if (linear === 0 && angular === 0) {
      stopManual(v); // キーを離した（操縦は続いている）
      sendUpdate(v);
      return { ok: true };
    }
    const ng = whyNotMove(v) ?? (v.mode === 'GOTO' ? '地点へ移動中は操縦できません' : null);
    if (ng) {
      endManual(v, ng);
      return { ok: false, error: ng };
    }
    beginManual(v);
    v.manual = { linear, angular, until: Date.now() + MANUAL_TIMEOUT_MS };
    v.status = 'RUNNING';
    return { ok: true };
  }
  if (event === 'manual_emergency_stop') {
    if (v.status === 'OFFLINE') return { ok: false, error: '通信断の車両には送れません' };
    endManual(v, '緊急停止');
    if (v.status !== 'ERROR') v.prevStatus = v.status;
    v.status = 'ERROR';
    v.speed = 0;
    const reason = 'Web画面から緊急停止しました';
    addLog(v.id, 'ERROR', reason, { code: 'WEB_ESTOP', source: 'web', reason });
    fire('vehicle:update', { id: v.id, status: 'ERROR', emergencyReason: reason, emergencyCode: 'WEB_ESTOP', emergencySource: 'web' });
    return { ok: true };
  }
  if (event === 'acknowledge_emergency') {
    if (v.status !== 'ERROR') return { ok: false, error: 'この車両は異常停止中ではありません' };
    v.status = v.prevStatus === 'ERROR' ? 'IDLE' : v.prevStatus;
    // 移動の途中だったら、解除してもすぐには動かさない（一時停止のまま。「再開」で続きを走る）
    const held = v.route.length > 1 || v.wait > 0;
    if (held) v.paused = true;
    addLog(v.id, 'INFO', '緊急状態を解除しました');
    sendUpdate(v);
    return held ? { ok: true, note: HELD_NOTE } : { ok: true };
  }
  return { ok: false, error: `デモでは未対応です: ${event}` };
}

// ---------------------------------------------------------------
// REST API の代わり（backend/src/main/routes.ts と同じ形で返す）
// ---------------------------------------------------------------
type Result = { status: number; data: unknown; headers?: Record<string, string> };
const ok = (data: unknown, status = 200): Result => ({ status, data });
const fail = (status: number, error: string): Result => ({ status, data: { error } });

const vehicleJson = (v: DemoVehicle) => ({
  id: v.id,
  name: v.name,
  status: v.status,
  batteryLevel: Math.round(v.battery * 10) / 10,
  currentX: v.x,
  currentY: v.y,
  currentTheta: v.theta,
  currentMapId: v.mapId,
  lastHeartbeat: iso(v.lastHb),
  cameraUrl: v.cameraUrl ?? null,
  camera2Url: v.camera2Url ?? null,
});

function getLogs(params: Record<string, unknown>): Result {
  const levels = typeof params.level === 'string' ? params.level.split(',') : null;
  const from = typeof params.from === 'string' ? Date.parse(params.from) : null;
  const to = typeof params.to === 'string' ? Date.parse(params.to) : null;
  const q = typeof params.q === 'string' ? params.q : '';
  const list = logs.filter((l) => {
    const at = Date.parse(l.timestamp);
    return (
      (!params.vehicleId || l.vehicleId === params.vehicleId) &&
      (!levels || levels.includes(l.level)) &&
      (from == null || at >= from) &&
      (to == null || at <= to) &&
      (!q || l.message.includes(q))
    );
  });
  const offset = Number(params.offset ?? 0);
  const limit = Math.min(Number(params.limit ?? 100), 1000);
  return { status: 200, data: list.slice(offset, offset + limit), headers: { 'x-total-count': String(list.length) } };
}

function assignTask(body: Record<string, unknown>, note?: string): Result {
  const t = tasks.find((x) => x.id === body.taskId);
  const v = vehicles.find((x) => x.id === body.vehicleId);
  if (!t) return fail(404, 'タスクが見つかりません');
  if (!v) return fail(404, '車両が見つかりません');
  if (t.status !== 'PENDING') return fail(409, 'このタスクは割り当て待ちではありません');
  if (v.status === 'OFFLINE') return fail(409, 'この車両は通信断のため割り当てられません');
  if (v.status === 'ERROR') return fail(409, 'この車両は異常停止中のため割り当てられません');
  if (v.taskId || v.mode === 'GOTO') return fail(409, 'この車両はほかのタスクの担当中のため割り当てられません');
  if (v.manual) return fail(409, 'この車両は手動操縦中のため割り当てられません');
  if (v.battery < ops.battMin) return fail(409, `この車両は電池残量が「割り当てない電池残量」（${ops.battMin}%）未満のため割り当てられません`);

  t.assignedVehicleId = v.id;
  t.progress = 0;
  setTaskStatus(t, 'ASSIGNED', note ?? `${v.name} に割り当てました`);
  v.taskId = t.id;
  v.mode = 'TASK';
  startRoute(v, wpPt(t.startLocation), t.startLocation, 'TO_START');
  addLog(v.id, 'INFO', `${t.id} を割り当てました（${t.startLocation} → ${t.targetLocation}）`);
  sendUpdate(v);
  fire('tasks:changed');
  return ok(t);
}

function readTask(body: Record<string, unknown>) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const start = wpByName(body.startLocation as string)?.name;
  const target = wpByName(body.targetLocation as string)?.name;
  return { title, start, target, priority: Number(body.priority ?? 0), scheduledAt: (body.scheduledAt as string | null) ?? null, autoAssign: body.autoAssign !== false };
}

// ---------------------------------------------------------------
// 設定変更の申請（backend の settings（packages/domain/src/settings/ と backend/src/settings/application/）と同じ決まり）
// ---------------------------------------------------------------
type DemoReview = { userId: string; reviewerName: string; decision: 'APPROVE' | 'REJECT'; comment: string | null; createdAt: string };
type DemoReq = {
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
  pledges: string[];
  status: ReqStatus;
  direct: boolean;
  requestedByUserId: string; // デモでは利用者 ID の代わりにユーザー名を使う
  requestedByName: string;
  appliedValue: string | null;
  appliedByName: string | null;
  signature: string | null;
  withdrawnAt: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reviews: DemoReview[];
};

// ログイン中の人（store.ts の startSession が知らせる）
let demoUser = { name: '', role: 'VIEWER' };
export function setDemoUser(name: string, role: string) {
  demoUser = { name, role };
}

let values: Record<string, string> = {};
// 項目ごとに、最後に変えた人と日時（運行管理システムの GET /api/settings の changes と同じ形。SETTINGS-100）
let changes: Record<string, { byName: string | null; at: string }> = {};
let requests: DemoReq[] = [];
let reqSeq = 1;
const OTHER_ADMINS = ['suzuki（デモ）', 'takahashi（デモ）']; // 【仮】承認を試すための、ほかの管理者

const allValues = (): Record<string, string> => ({ ...values, battWarn: String(ops.battWarn), battMin: String(ops.battMin) });
const reqChanged = () => fire('change-requests:changed');
const settingsChanged = () => fire('settings:changed', { ops, values: allValues() });

// 理由・効果・安全のルール案・承認に添える言葉の長さの上限（運行管理システムと同じ）
const TEXT_MAX = 500;
const TOO_LONG = `内容が長すぎます（${TEXT_MAX}文字まで）`;

function makeReq(key: string, value: string, by: string, d: { reason: string; effect?: string; safetyRule?: string }, at = Date.now()): DemoReq {
  const item = settingItem(key)!;
  return {
    id: `req-${String(reqSeq++).padStart(3, '0')}`,
    settingKey: key,
    settingLabel: item.label,
    rank: item.rank,
    currentValue: allValues()[key],
    requestedValue: value,
    reason: d.reason,
    effect: d.effect ?? null,
    safetyRule: d.safetyRule ?? null,
    pledgedAt: item.rank === 3 ? iso(at) : null,
    pledges: item.rank === 3 ? [...CHANGE_PLEDGES] : [],
    status: 'PENDING',
    direct: false,
    requestedByUserId: by,
    requestedByName: by,
    appliedValue: null,
    appliedByName: null,
    signature: null,
    withdrawnAt: null,
    appliedAt: null,
    createdAt: iso(at),
    updatedAt: iso(at),
    reviews: [],
  };
}

// 最初の状態：オペレーターからの申請が2件（L2 と L3）
function resetRequests() {
  reqSeq = 1;
  notices = [];
  noticeSeq = 1;
  values = Object.fromEntries(SETTING_ITEMS.map((i) => [i.key, i.def]));
  changes = {};
  const t = Date.now();
  requests = [
    makeReq('maxSpeed', '0.50', 'sato', { reason: '直線の広い通路での搬送に時間がかかり、1日の搬送回数が目標に届かないため。', effect: '1回あたりの搬送時間が短くなり、1日の搬送回数を増やせる見込み。', safetyRule: '入荷口付近は従来の速度を維持し、変更後1週間は監視担当を置く。' }, t - 20 * 60_000),
    makeReq('battWarn', '35', 'sato', { reason: '警告が出てから充電に戻るまでの時間が足りず、走行中に電池が切れる車両があるため。', effect: '警告が早く出るため、充電に戻る余裕ができ、電池切れによる停止が減る見込み。' }, t - 45 * 60_000),
  ];
}

// 値の確かめ（端末の側と同じ。運行管理システムとも同じ決まり）。だめならエラーの文。sameOk なら今の値と同じでも通す（反映のとき）
function checkValue(key: string, raw: string, sameOk = false): string | null {
  const values = allValues();
  return valueError(key, raw, sameOk ? { ...values, [key]: '\u0000' } : values);
}

function writeValue(key: string, v: string, by: string) {
  if (key === 'battWarn') ops = { ...ops, battWarn: Number(v) };
  else if (key === 'battMin') ops = { ...ops, battMin: Number(v) };
  else values[key] = v;
  changes[key] = { byName: by, at: iso() };
}

const hasOpen = (key: string) => requests.some((r) => r.settingKey === key && (r.status === 'PENDING' || r.status === 'APPROVED'));
const isAdmin = () => demoUser.role === 'ADMIN';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function createRequest(body: Record<string, unknown>): Result {
  if (demoUser.role === 'VIEWER') return fail(403, 'この操作の権限がありません');
  const key = str(body.key);
  const item = settingItem(key);
  if (!item) return fail(400, 'この項目は申請できません');
  const err = checkValue(key, str(body.value));
  if (err) return fail(400, err);
  if (!str(body.reason)) return fail(400, '理由を入力してください');
  if (item.rank >= 2 && !str(body.effect)) return fail(400, '変更による効果を入力してください');
  if (item.rank === 3 && !str(body.safetyRule)) return fail(400, '安全に関するルール案を入力してください');
  const pledges = Array.isArray(body.pledges) ? body.pledges.map(str) : [];
  if (item.rank === 3 && !CHANGE_PLEDGES.every((p) => pledges.includes(p))) return fail(400, '誓約の3項目すべてに同意してください');
  if ([body.reason, body.effect, body.safetyRule].some((t) => str(t).length > TEXT_MAX)) return fail(400, TOO_LONG);
  if (hasOpen(key)) return fail(409, 'この項目には、処理中の申請がすでにあります');
  const r = makeReq(key, str(body.value), demoUser.name, { reason: str(body.reason), effect: str(body.effect) || undefined, safetyRule: str(body.safetyRule) || undefined });
  requests.unshift(r);
  reqChanged();
  return ok(r, 201);
}

function addReview(r: DemoReq, name: string, decision: 'APPROVE' | 'REJECT', comment: string) {
  const before = r.status;
  r.reviews.push({ userId: name, reviewerName: name, decision, comment: comment || null, createdAt: iso() });
  const approvals = r.reviews.filter((v) => v.decision === 'APPROVE');
  r.status = decision === 'REJECT' ? 'REJECTED' : approvals.length >= needApprovals(r.rank) ? 'APPROVED' : 'PENDING';
  r.updatedAt = iso();
  reqChanged();
  // 運行管理システムと同じく、不承認なら申請者にお知らせ、変更待ちになったら承認した管理者に知らせる
  if (r.status === 'REJECTED') addNotices('REJECTED', r, [r.requestedByUserId]);
  if (before === 'PENDING' && r.status === 'APPROVED' && approvals.some((v) => v.userId === demoUser.name)) {
    fire('change-requests:apply-requested', { requestId: r.id, settingKey: r.settingKey, settingLabel: r.settingLabel, requestedValue: r.requestedValue });
  }
}

// ---- 申請のお知らせと、対応を待つ申請の件数（運行管理システムの setting_notices・waiting-count と同じ決まり） ----
type DemoNotice = { id: string; userId: string; kind: 'REJECTED' | 'APPLIED'; request: DemoReq; createdAt: number; readAt: number | null };
let notices: DemoNotice[] = [];
let noticeSeq = 1;
const NOTICE_KEEP_MS = 30 * 86_400_000;

function addNotices(kind: DemoNotice['kind'], r: DemoReq, userIds: string[]) {
  const at = Date.now();
  notices = notices.filter((n) => at - n.createdAt < NOTICE_KEEP_MS);
  for (const userId of userIds) {
    const n: DemoNotice = { id: `notice-${noticeSeq++}`, userId, kind, request: r, createdAt: at, readAt: null };
    notices.push(n);
    if (userId === demoUser.name) fire('notices:new', noticeBody(n));
  }
}

function noticeBody(n: DemoNotice) {
  const r = n.request;
  const rejected = [...r.reviews].reverse().find((v) => v.decision === 'REJECT');
  return {
    id: n.id,
    kind: n.kind,
    requestId: r.id,
    settingKey: r.settingKey,
    settingLabel: r.settingLabel,
    before: r.currentValue,
    after: n.kind === 'APPLIED' ? (r.appliedValue ?? r.requestedValue) : r.requestedValue,
    by: n.kind === 'APPLIED' ? (r.appliedByName ?? '') : (rejected?.reviewerName ?? ''),
    comment: n.kind === 'REJECTED' ? (rejected?.comment ?? null) : null,
    createdAt: iso(n.createdAt),
  };
}

/** デモの「全員」：ログイン中の人と、ほかの管理者 */
const everyoneExcept = (name: string) => [demoUser.name, ...OTHER_ADMINS].filter((n) => n !== name);

function noticeRoute(key: string, id: string, body: Record<string, unknown>): Result | null {
  if (key === 'GET /notices') {
    const at = Date.now();
    const mine = notices.filter((n) => n.userId === demoUser.name && n.readAt === null && at - n.createdAt < NOTICE_KEEP_MS);
    return ok(mine.sort((a, b) => b.createdAt - a.createdAt).map(noticeBody));
  }
  if (key === 'POST /notices/:id' && id === 'read') {
    const ids = Array.isArray(body.ids) ? body.ids : [];
    for (const n of notices) if (n.userId === demoUser.name && ids.includes(n.id)) n.readAt ??= Date.now();
    return ok(null, 204);
  }
  if (key === 'GET /change-requests/:id' && id === 'waiting-count') {
    if (!isAdmin()) return ok({ count: 0 });
    const me = demoUser.name;
    const count = requests.filter(
      (r) =>
        (r.status === 'PENDING' && r.requestedByUserId !== me && !r.reviews.some((v) => v.userId === me)) ||
        (r.status === 'APPROVED' && r.reviews.some((v) => v.userId === me && v.decision === 'APPROVE')),
    ).length;
    return ok({ count });
  }
  return null;
}

function reviewRequest(r: DemoReq, body: Record<string, unknown>): Result {
  if (!isAdmin()) return fail(403, 'この操作の権限がありません');
  const decision = body.decision === 'APPROVE' || body.decision === 'REJECT' ? body.decision : null;
  const comment = str(body.comment);
  if (!decision) return fail(400, '承認か不承認かを指定してください');
  if (decision === 'REJECT' && !comment) return fail(400, '不承認の理由を入力してください');
  if (comment.length > TEXT_MAX) return fail(400, TOO_LONG);
  // 変更待ちの申請は、承認はできないが、申請者以外の管理者なら（承認した人も）不承認にできる（運行管理システムと同じ）
  const rejectApproved = r.status === 'APPROVED' && decision === 'REJECT';
  if (r.status !== 'PENDING' && !rejectApproved) return fail(409, 'この申請は承認待ちではありません');
  if (r.requestedByName === demoUser.name) return fail(403, '自分の申請は承認・不承認できません');
  if (!rejectApproved && r.reviews.some((v) => v.reviewerName === demoUser.name)) return fail(409, 'この申請にはすでに回答しています');
  addReview(r, demoUser.name, decision, comment);
  return ok(r);
}

// 【仮】ほかの管理者として承認する
function demoApprove(r: DemoReq): Result {
  if (!isAdmin()) return fail(403, 'この操作の権限がありません');
  if (r.status !== 'PENDING') return fail(409, 'この申請は承認待ちではありません');
  const name = OTHER_ADMINS.find((n) => n !== r.requestedByName && !r.reviews.some((v) => v.reviewerName === n));
  if (!name) return fail(409, 'デモで承認できる管理者がもういません');
  addReview(r, name, 'APPROVE', '');
  return ok(r);
}

function withdrawRequest(r: DemoReq): Result {
  if (r.requestedByName !== demoUser.name) return fail(403, '自分の申請だけ取り下げられます');
  if (r.status !== 'PENDING' && r.status !== 'APPROVED') return fail(409, '承認待ち・変更待ちの申請だけ取り下げられます');
  r.status = 'WITHDRAWN';
  r.updatedAt = iso();
  r.withdrawnAt = r.updatedAt;
  reqChanged();
  return ok(r);
}

function applyRequest(r: DemoReq, body: Record<string, unknown>): Result {
  if (!isAdmin()) return fail(403, 'この操作の権限がありません');
  // デモにはパスワードが無いので、サインは空でなければよい（運行管理システムは本人のパスワードと照らし合わせる）
  if (typeof body.signature !== 'string' || !body.signature) return fail(400, 'パスワードを入力してください');
  if (r.status === 'APPLIED') return fail(409, 'この申請は変更済みです');
  if (r.status !== 'APPROVED') return fail(409, '必要な承認が済んだ申請だけ変更できます');
  if (!r.reviews.some((v) => v.reviewerName === demoUser.name && v.decision === 'APPROVE')) return fail(403, 'この申請を承認した管理者だけが変更できます');
  const err = checkValue(r.settingKey, r.requestedValue, true);
  if (err) return fail(409, `${err}（申請のあとに条件が変わりました）`);
  writeValue(r.settingKey, r.requestedValue, demoUser.name);
  Object.assign(r, { status: 'APPLIED', appliedValue: r.requestedValue, appliedByName: demoUser.name, signature: demoUser.name, appliedAt: iso(), updatedAt: iso() });
  settingsChanged();
  reqChanged();
  addNotices('APPLIED', r, everyoneExcept(demoUser.name));
  return ok(r);
}

function directChange(body: Record<string, unknown>): Result {
  if (!isAdmin()) return fail(403, 'この操作の権限がありません');
  const key = str(body.key);
  const item = settingItem(key);
  const value = str(body.value);
  if (!item) return fail(400, 'この項目は変更できません');
  if (item.rank >= 3) return fail(403, 'L3 の項目は、管理者でも申請と2人の承認が必要です');
  if (typeof body.signature !== 'string' || !body.signature) return fail(400, 'パスワードを入力してください');
  if (str(body.reason).length > TEXT_MAX) return fail(400, TOO_LONG);
  const err = checkValue(key, value);
  if (err) return fail(400, err);
  if (hasOpen(key)) return fail(409, 'この項目には処理中の申請があります。先に申請を処理してください');
  const r = makeReq(key, value, demoUser.name, { reason: str(body.reason) || '管理者による直接の変更' });
  writeValue(key, value, demoUser.name);
  Object.assign(r, { status: 'APPLIED', direct: true, appliedValue: value, appliedByName: demoUser.name, signature: demoUser.name, appliedAt: iso() });
  requests.unshift(r);
  settingsChanged();
  reqChanged();
  addNotices('APPLIED', r, everyoneExcept(demoUser.name));
  return ok(r, 201);
}

// 申請の応答（運行管理システムと同じく、要る承認の数のうち何人が承認したかを付ける。SETTINGS-090）
const reqJson = (r: DemoReq) => ({ ...r, approvals: r.reviews.filter((v) => v.decision === 'APPROVE').length, approvalsNeeded: needApprovals(r.rank) });
const isOpen = (r: DemoReq) => r.status === 'PENDING' || r.status === 'APPROVED';
// 一覧の並び：処理中を古い順に先に、終わった申請と直接の変更を新しい順に（運行管理システムと同じ。SETTINGS-074・102）
const ordered = (list: DemoReq[]) => [
  ...list.filter(isOpen).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  ...list.filter((r) => !isOpen(r)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
];

function requestRoute(key: string, id: string, body: Record<string, unknown>): Result | null {
  const res = requestResult(key, id, body);
  // 申請を1件返す操作には、承認の数を付ける
  if (res && res.data && typeof res.data === 'object' && 'reviews' in res.data) return { ...res, data: reqJson(res.data as DemoReq) };
  return res;
}

function requestResult(key: string, id: string, body: Record<string, unknown>): Result | null {
  if (key === 'GET /change-requests') return ok(ordered(isAdmin() ? requests : requests.filter((r) => r.requestedByUserId === demoUser.name)).map(reqJson));
  // 処理中の申請の要約（だれの申請でも、全員に。中身は返さない。SETTINGS-082）
  if (key === 'GET /change-requests/:id' && id === 'open')
    return ok(ordered(requests.filter(isOpen)).map((r) => ({ settingKey: r.settingKey, settingLabel: r.settingLabel, status: r.status, requestedByName: r.requestedByName, createdAt: r.createdAt })));
  if (key === 'POST /change-requests') return createRequest(body);
  if (key === 'POST /settings/:id') return id === 'direct' ? directChange(body) : null;
  if (!key.startsWith('POST /change-requests/:id/')) return null;
  const r = requests.find((x) => x.id === id);
  if (!r) return fail(404, '申請が見つかりません');
  switch (key.slice('POST /change-requests/:id/'.length)) {
    case 'review':
      return reviewRequest(r, body);
    case 'withdraw':
      return withdrawRequest(r);
    case 'apply':
      return applyRequest(r, body);
    case 'demo-approve':
      return demoApprove(r);
    default:
      return null;
  }
}

function route(method: string, path: string, params: Record<string, unknown>, body: Record<string, unknown>): Result {
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  const [res, id, sub] = seg;
  const key = `${method} /${res}${id ? (id === 'assign' ? '/assign' : '/:id') : ''}${sub ? `/${sub}` : ''}`;
  const notice = noticeRoute(key, id, body);
  if (notice) return notice;
  const req = requestRoute(key, id, body);
  if (req) return req;

  switch (key) {
    case 'GET /vehicles':
      return ok(vehicles.map(vehicleJson));
    case 'GET /vehicles/:id': {
      const v = need(id);
      return v ? ok(vehicleJson(v)) : fail(404, '車両が見つかりません');
    }
    case 'POST /vehicles': {
      const newId = typeof body.id === 'string' ? body.id.trim().toUpperCase() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!/^AGV-\d{2}$/.test(newId)) return fail(400, '車両IDは「AGV-数字2桁」の形にしてください（例: AGV-05）');
      if (!name) return fail(400, '表示名を入力してください');
      if (need(newId)) return fail(409, 'その車両IDはすでに登録されています');
      const v = makeVehicle(newId, name, 'Home', 'OFFLINE', 100);
      vehicles.push(v);
      fire('vehicles:changed');
      return ok(vehicleJson(v), 201);
    }
    case 'PATCH /vehicles/:id': {
      const v = need(id);
      if (!v) return fail(404, '車両が見つかりません');
      v.name = String(body.name ?? v.name).trim() || v.name;
      if (body.cameraUrl !== undefined) v.cameraUrl = typeof body.cameraUrl === 'string' ? body.cameraUrl : null;
      if (body.camera2Url !== undefined) v.camera2Url = typeof body.camera2Url === 'string' ? body.camera2Url : null;
      fire('vehicle:update', { id: v.id, name: v.name, cameraUrl: v.cameraUrl ?? null, camera2Url: v.camera2Url ?? null });
      return ok(vehicleJson(v));
    }
    case 'DELETE /vehicles/:id': {
      const v = need(id);
      if (!v) return fail(404, '車両が見つかりません');
      if (v.taskId) return fail(409, '割り当て済み・実行中のタスクがあるため削除できません。先にタスクを中止してください');
      vehicles = vehicles.filter((x) => x !== v); // 記録は残す（FLEET-066）
      fire('vehicles:changed');
      return ok({ ok: true });
    }
    case 'POST /vehicles/:id/test-online': {
      const v = need(id);
      if (!v) return fail(404, '車両が見つかりません');
      if (v.status === 'ERROR') return fail(409, '異常停止中の車両は切り替えられません。先に緊急状態を解除してください');
      if (body.online) {
        if (v.status === 'OFFLINE') v.status = 'IDLE';
      } else {
        clearVehicleTask(v);
        v.status = 'OFFLINE';
      }
      addLog(v.id, 'INFO', `【テスト】手動で${body.online ? 'オンライン' : 'オフライン'}にしました`);
      fire('vehicle:update', { id: v.id, status: v.status });
      return ok(vehicleJson(v));
    }
    case 'GET /tasks':
      return ok(listTasks(params.view).map((t) => ({ ...t, autoDispatchNote: t.status === 'PENDING' ? (autoNotes.get(t.id) ?? null) : null })));
    case 'GET /tasks/:id': {
      const t = tasks.find((x) => x.id === id);
      return t ? ok(t) : fail(404, 'タスクが見つかりません');
    }
    case 'POST /tasks': {
      const d = readTask(body);
      if (!d.title || !d.start || !d.target) return fail(400, 'タイトル・出発地・目的地を入力してください（地点は一覧にあるものだけ使えます）');
      const t = makeTask(d.title, d.start, d.target, d.priority);
      t.scheduledAt = d.scheduledAt;
      t.autoAssign = d.autoAssign;
      t.createdByUser = { username: 'demo' };
      tasks.unshift(t);
      fire('tasks:changed');
      return ok(t, 201);
    }
    case 'POST /tasks/assign':
      return assignTask(body);
    case 'PATCH /tasks/:id': {
      const t = tasks.find((x) => x.id === id);
      if (!t) return fail(404, 'タスクが見つかりません');
      if (t.status !== 'PENDING') return fail(409, '配車済みのタスクは内容を編集できません');
      const d = readTask(body);
      if (!d.title || !d.start || !d.target) return fail(400, 'タイトル・出発地・目的地を入力してください（地点は一覧にあるものだけ使えます）');
      Object.assign(t, { title: d.title, startLocation: d.start, targetLocation: d.target, priority: d.priority, scheduledAt: d.scheduledAt, autoAssign: d.autoAssign });
      fire('tasks:changed');
      return ok(t);
    }
    case 'DELETE /tasks/:id': {
      const t = tasks.find((x) => x.id === id);
      if (!t) return fail(404, 'タスクが見つかりません');
      if (!['PENDING', 'ASSIGNED', 'IN_PROGRESS'].includes(t.status)) return fail(409, '既に完了・失敗・キャンセル済みのタスクです');
      const v = vehicles.find((x) => x.id === t.assignedVehicleId && x.taskId === t.id);
      setTaskStatus(t, 'CANCELLED', v ? 'タスクを中止しました' : 'タスクを取り消しました');
      if (v) {
        clearVehicleTask(v);
        addLog(v.id, 'WARN', `${t.id} を中止しました`);
        sendUpdate(v);
      }
      fire('tasks:changed');
      return ok({ ok: true });
    }
    case 'POST /tasks/:id/reissue': {
      const t = tasks.find((x) => x.id === id);
      if (!t) return fail(404, 'タスクが見つかりません');
      if (!['FAILED', 'CANCELLED'].includes(t.status)) return fail(409, '失敗・取り消し済みのタスクだけ再発行できます');
      if (tasks.some((x) => x.reissuedFrom === t.id)) return fail(409, 'このタスクはもう再発行しました');
      const n = makeTask(t.title, t.startLocation, t.targetLocation, t.priority);
      n.scheduledAt = t.scheduledAt;
      n.autoAssign = t.autoAssign;
      n.createdByUser = { username: 'demo' };
      n.reissuedFrom = t.id;
      n.histories = [{ status: 'PENDING', note: `タスク「${t.title}」から再発行しました（操作: demo）`, timestamp: iso() }];
      tasks.unshift(n);
      fire('tasks:changed');
      return ok(n, 201);
    }
    case 'GET /logs':
      return getLogs(params);
    case 'GET /settings':
      return ok({ ops, values: allValues(), changes });
    default:
      return fail(404, `デモでは未対応のAPIです: ${method} ${path}`);
  }
}

// axios の adapter として使う。実サーバーには送らず、ここで応答を作る
export async function demoAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  let body: Record<string, unknown> = {};
  if (typeof config.data === 'string') {
    try {
      body = JSON.parse(config.data) as Record<string, unknown>;
    } catch {
      body = {};
    }
  }
  const r = route((config.method ?? 'get').toUpperCase(), config.url ?? '', (config.params ?? {}) as Record<string, unknown>, body);
  // 取得元のオブジェクトを画面側と共有しないよう、コピーして返す
  const response: AxiosResponse = { data: JSON.parse(JSON.stringify(r.data)), status: r.status, statusText: String(r.status), headers: r.headers ?? {}, config };
  if (r.status >= 400) throw new AxiosError(`デモ: ${r.status}`, AxiosError.ERR_BAD_REQUEST, config, null, response);
  return response;
}
