// 車両詳細ページ：カメラと物理センサーを並べて映す。手動操縦（WASD）もここに置く
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { canOperate, closeDrawer, estop, manualDrive, manualDriveEnd, manualDriveStart, nav, openLog, S, toast, useStore, veh } from '../../shared/store/store';
import { isRecoverableEmergencyCode } from '@ve-con/domain';
import type { Vehicle } from '../../shared/store/data';
import { VehiclePanel } from './Drawer';
import { Camera } from './Camera';
import { MapView } from '../map/MapView';
import { SonarView } from './SonarView';
import { DRIVE_SEND_MS, LINEAR_DEFAULT, LINEAR_MAX, LINEAR_MIN, LINEAR_STEP, TURN_DEFAULT, TURN_SPEEDS, clampLinear, driveVelocity, type DriveKey } from './manualDriveSpeed';
import { Btn, Card, LvChip, Tag, VChip } from '../../shared/ui/ui';
import { cx, fmtT } from '../../shared/ui/uiUtils';

const DANGER_CM = 40; // これ未満で「赤」。SonarView の赤の基準と同じ値にそろえる
const SAFE_HOLD_MS = 2000; // 安全な状態がこの時間続いたら、地図に戻す（40cm 付近でのちらつき防止）

type SensorState = 'danger' | 'safe' | 'unknown';

// センサーの状態：危険（基準未満がある）／安全（新しい値があり、全部基準以上）／不明（値が古い・測れていない）
function sensorState(v?: Vehicle): SensorState {
  if (!v || !v.online || !(v.sensorAt > 0) || Date.now() - v.sensorAt >= 3000) return 'unknown';
  const cms = [...(v.scan8 ?? []), v.usFront]
    .filter((m): m is number => typeof m === 'number' && Number.isFinite(m) && m > 0)
    .map((m) => Math.round(m * 100));
  if (!cms.length) return 'unknown';
  return cms.some((cm) => cm < DANGER_CM) ? 'danger' : 'safe';
}

export function VehicleDetail() {
  const { id } = useParams();
  const s = useStore();
  const v = veh(id);
  const [side, setSide] = useState<'sensor' | 'map'>('sensor');

  // 危険で自動的にセンサーへ切り替えたか（そのときだけ、安全になったら地図に戻す）
  const autoSwitchedRef = useRef(false);
  const state = sensorState(v);

  useEffect(() => {
    if (state === 'danger') {
      // 地図を見ていたら、センサーへ切り替える。切り替えたことを覚えておく
      setSide((cur) => {
        if (cur === 'map') autoSwitchedRef.current = true;
        return 'sensor';
      });
      return;
    }
    if (state === 'safe' && autoSwitchedRef.current) {
      // 安全な状態が続いたら、地図に戻す。途中でまた危険になれば、取り消す
      const t = setTimeout(() => {
        autoSwitchedRef.current = false;
        setSide('map');
      }, SAFE_HOLD_MS);
      return () => clearTimeout(t);
    }
  }, [state]);

  useEffect(() => {
    autoSwitchedRef.current = false;
    if (S.drawer?.type === 'vehicle') closeDrawer();
  }, [id]);

  if (!v) {
    return (
      <div className="p-6">
        <p>車両「{id}」が見つかりません</p>
        <Btn onClick={() => nav('/')}>← 運行モニターへ</Btn>
      </div>
    );
  }
  const logs = s.logs.filter((l) => l.vid === v.id).slice(0, 12);

  return (
    <div className="h-full overflow-auto p-3">
      {/* ワイド画面でも広がりすぎないよう最大幅（max-w-7xl）と中央寄せ（mx-auto）を適用 */}
      <div className="mx-auto max-w-7xl">
        <div className="mb-3 flex items-center gap-3">
          <Btn size="sm" onClick={() => nav('/')}>
            ← 運行モニター
          </Btn>
          <h2 className="m-0 text-xl font-bold">
            {v.name} <span className="text-sm font-normal text-slate-500">{v.id}</span>
          </h2>
          <VChip v={v} />
          <span className="ml-auto text-xs text-slate-500">SPACE キーでも緊急停止できます</span>
        </div>

        <div className="space-y-3">
          {/* 上段：カメラ（手動操縦HUD重ね）と、その横に「物理センサー／地図」の切り替え */}
          <div className="grid h-[60vh] min-h-[460px] grid-cols-[minmax(0,1fr)_360px] gap-3">
            <CameraDriveCard key={v.id} v={v} />
            <Card
              title={
                side === 'sensor' ? (
                  <>
                    物理センサー<span className="text-xs font-normal text-slate-500">アラウンドビュー（LiDAR）</span> {s.demo && <Tag tone="amber">デモ表示</Tag>}
                  </>
                ) : (
                  '位置'
                )
              }
              right={
                <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-normal dark:bg-slate-800">
                  {(
                    [
                      ['sensor', 'センサー'],
                      ['map', '地図'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={side === k}
                      onClick={(e) => {
                        autoSwitchedRef.current = false; // 自分で選んだら、自動では戻さない
                        setSide(k);
                        e.currentTarget.blur(); // フォーカスが残ると SPACE の緊急停止が効かないので外す
                      }}
                      className={cx('rounded-md px-2.5 py-1', side === k ? 'bg-white font-bold text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200')}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              }
              bodyClass="relative min-h-0 flex-1"
              className="flex flex-col"
            >
              {side === 'sensor' ? <SonarView v={v} /> : <MapView mapKey="detail" focusId={v.id} />}
            </Card>
          </div>

          {/* 下段：状態と操作（地図は上段に移したので、横いっぱいに広げる） */}
          <Card title="状態と操作" bodyClass="columns-2 gap-8 p-4 [&>*]:mb-4 [&>*]:break-inside-avoid">
            <VehiclePanel v={v} />
          </Card>

          <Card title="この車両のログ">
            <table className="w-full text-sm">
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id} className="cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800" onClick={() => openLog(l.id)}>
                    <td className="w-20 px-4 py-1.5 text-slate-500">{fmtT(l.at)}</td>
                    <td className="w-16 py-1.5">
                      <LvChip l={l.level} />
                    </td>
                    <td className="py-1.5">{l.message}</td>
                  </tr>
                ))}
                {!logs.length && (
                  <tr>
                    <td className="px-4 py-3 text-slate-400">ログはありません</td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------
// 手動操縦（WASD）。「操縦を始める」を押してから、キーを押している間だけ動く。
// 離す・別のウィンドウに移る・ページを離れると止まる。SPACE は緊急停止
// 画面は、カメラ映像の上に重ねるレースゲーム風の HUD（DriveHud）
// ---------------------------------------------------------------
const KEY_OF: Record<string, DriveKey> = { KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D' };

// 指令を、矢印と言葉にする
function driveLabel(linear: number) {
  if (linear === 0) return { arrow: '■', text: '停止' };
  return linear > 0 ? { arrow: '↑', text: '前進' } : { arrow: '↓', text: '後退' };
}
// 前後の速さはスライダー、曲がる速さは3段階（manualDriveSpeed.ts。REMOTE-031・071）

// 自動で戻る異常（自己位置を見失った・障害物で進めないなど。SAFETY-020）は、手で動かして立て直せるよう、操縦は許す

function whyCannotDrive(v: Vehicle) {
  if (!v.online) return '通信断の車両は操縦できません';
  if (v.status === 'ERROR' && !(v.err && !v.err.latched && isRecoverableEmergencyCode(v.err.code))) {
    return '異常停止中は操縦できません（先に緊急状態を解除してください）';
  }
  if (v.taskId) return 'タスクを実行中は操縦できません（先にタスクを中止してください）';
  if (v.mode === 'GOTO') return '地点へ移動中は操縦できません';
  return null;
}

// 手動操縦の中身（キー入力・送信・開始と終了）。画面（HUD）とは分けてある
function useManualDrive(v: Vehicle) {
  useStore();
  const [armed, setArmed] = useState(false);
  const [keys, setKeys] = useState<Set<DriveKey>>(new Set());
  const [linear, setLinear] = useState(LINEAR_DEFAULT);
  const [turn, setTurn] = useState(TURN_DEFAULT);
  const reason = whyCannotDrive(v);
  const active = armed && !reason; // 車両が止められない状態になったら、操縦も自動で終わる

  // 送信ループから最新の値を読むための入れ物
  const keysRef = useRef(keys);
  const speedRef = useRef({ linear, angular: TURN_SPEEDS[turn].angular });
  const movingRef = useRef(false);
  useEffect(() => {
    keysRef.current = keys;
    speedRef.current = { linear, angular: TURN_SPEEDS[turn].angular };
  });

  useEffect(() => {
    if (!active) return;
    const release = () => setKeys(new Set());
    const down = (e: KeyboardEvent) => {
      const k = KEY_OF[e.code];
      if (!k || S.modal || (e.target as Element).closest('input, textarea, select')) return;
      e.preventDefault();
      setKeys((prev) => (prev.has(k) ? prev : new Set(prev).add(k)));
    };
    const up = (e: KeyboardEvent) => {
      const k = KEY_OF[e.code];
      if (!k) return;
      setKeys((prev) => {
        const next = new Set(prev);
        next.delete(k);
        return next;
      });
    };
    const hidden = () => document.hidden && release();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', hidden);

    // 押している間は 0.2 秒ごとに送る。離したら 1 回だけ「止まれ」を送る
    const stop = () => {
      if (!movingRef.current) return;
      movingRef.current = false;
      void manualDrive(v.id, 0, 0);
    };
    const timer = setInterval(() => {
      const sp = speedRef.current;
      const { linear, angular } = driveVelocity(keysRef.current, sp.linear, sp.angular);
      if (linear === 0 && angular === 0) return stop();
      movingRef.current = true;
      manualDrive(v.id, linear, angular).then((r) => {
        if (r.ok || !movingRef.current) return;
        movingRef.current = false;
        setArmed(false);
        setKeys(new Set());
        toast(`手動操縦を止めました: ${r.error}`, 'error');
      });
    }, DRIVE_SEND_MS);

    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', hidden);
      stop(); // 操縦をやめた・ページを離れたときも止める
      void manualDriveEnd(v.id); // 操縦の終わりをサーバーに知らせる（ログの「終了」はここで 1 回だけ）
    };
  }, [active, v.id]);

  const toggle = async () => {
    // ボタンにフォーカスが残ると SPACE の緊急停止が効かないので外す
    (document.activeElement as HTMLElement | null)?.blur();
    setKeys(new Set());
    if (armed) return setArmed(false); // 終わりの知らせは、上の後片付けが送る
    // 操縦の始まりをサーバーに知らせる（ログの「開始」。ほかの人が操縦中なら断られる）
    const r = await manualDriveStart(v.id);
    if (!r.ok) return toast(`手動操縦を始められません: ${r.error}`, 'error');
    setArmed(true);
  };

  const shown = active ? keys : new Set<DriveKey>();
  // いま送っている指令（HUD のメーターとバーに出す）
  const cmd = driveVelocity(shown, linear, TURN_SPEEDS[turn].angular);
  return { active, armed, shown, linear, setLinear, turn, setTurn, reason, toggle, cmd };
}

type Drive = ReturnType<typeof useManualDrive>;

// カメラ映像のカード：映像の上に、手動操縦の HUD を重ねる
function CameraDriveCard({ v }: { v: Vehicle }) {
  const drive = useManualDrive(v);
  return (
    <Card
      title={
        <>
          カメラ映像・手動操縦 {S.demo && <Tag tone="blue">デモ</Tag>}
        </>
      }
      right={
        canOperate() && (
          <Btn size="sm" variant={drive.active ? 'danger' : 'pri'} disabled={!!drive.reason && !drive.armed} title={drive.reason ?? undefined} onClick={drive.toggle}>
            {drive.active ? '■ 操縦をやめる' : '▶ 操縦を始める'}
          </Btn>
        )
      }
      bodyClass="relative min-h-0 flex-1"
    >
      <Camera v={v} hideUrl />
      <DriveHud v={v} drive={drive} />
    </Card>
  );
}

// ---------------------------------------------------------------
// レースゲーム風の HUD（カメラ映像の下側に重ねる）
// 左：WASD と速さ 中央：スピードメーター・加速／後退 右：緊急停止
// ---------------------------------------------------------------
const GLASS = 'rounded-xl bg-black/25 text-white ring-1 ring-white/20 backdrop-blur-[2px] drop-shadow';

function HudKey({ k, on }: { k: string; on?: boolean }) {
  return (
    <div
      className={cx(
        'flex h-9 w-9 items-center justify-center rounded-md border-2 text-sm font-bold transition',
        on ? 'border-cyan-300 bg-cyan-400 text-slate-900 shadow-[0_0_12px_rgba(34,211,238,0.8)]' : 'border-white/40 text-white',
      )}
    >
      {k}
    </div>
  );
}

// 縦のバー（加速・後退）。いま送っている指令の大きさを出す
function VBar({ value, className, label }: { value: number; className: string; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="relative h-[72px] w-2.5 overflow-hidden rounded-full bg-white/15">
        <div className={cx('absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-100', className)} style={{ height: `${Math.min(1, value) * 100}%` }} />
      </div>
      <span className="text-[10px] text-white/60">{label}</span>
    </div>
  );
}

// 目標の値に、少し遅れて追いつく値（針がなめらかに動くように）
function useEased(target: number) {
  const [val, setVal] = useState(0);
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  });
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      setVal((cur) => {
        const next = cur + (targetRef.current - cur) * Math.min(1, dt * 6);
        return Math.abs(next - targetRef.current) < 0.001 ? targetRef.current : next; // 十分近づいたら止める
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return val;
}

function DriveHud({ v, drive }: { v: Vehicle; drive: Drive }) {
  const { active, shown, linear: speed, setLinear, turn, setTurn, reason } = drive;
  const linear = drive.cmd.linear;
  // 車両から速度は届かないので、針と数字は「送っている指令の速さ（想定）」。黄色の点が、指令そのもの
  const shownSpeed = useEased(active ? Math.abs(linear) : 0);
  const frac = Math.min(1, shownSpeed / LINEAR_MAX);
  const cmdFrac = Math.min(1, Math.abs(linear) / LINEAR_MAX);
  const th = (f: number) => Math.PI - f * Math.PI; // 0 が左端、1 が右端の半円
  const needle = { x: 100 + 66 * Math.cos(th(frac)), y: 100 - 66 * Math.sin(th(frac)) };
  const mark = { x: 100 + 90 * Math.cos(th(cmdFrac)), y: 100 - 90 * Math.sin(th(cmdFrac)) };
  const gaugeColor = frac > 0.9 ? '#ef4444' : frac > 0.7 ? '#f59e0b' : '#22d3ee';
  const label = driveLabel(linear); 
  const msg = !canOperate() ? '閲覧のみの権限では操縦できません' : reason ?? (active ? null : '「▶ 操縦を始める」を押すと、WASD で操縦できます');

  return (
    <div className="pointer-events-none absolute inset-0">
      {msg && <div className={cx(GLASS, 'absolute top-2 left-1/2 max-w-[50%] -translate-x-1/2 truncate px-3 py-1 text-xs')}>{msg}</div>}

      <div className={cx('absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-3 transition-opacity', !active && 'opacity-60')}>
        {/* 左：WASD と、その下に無段階の速度スライダー */}
        <div className={cx(GLASS, 'space-y-2 p-2')}>
          <div className="mx-auto grid w-fit grid-cols-3 gap-1">
            <div />
            <HudKey k="W" on={shown.has('W')} />
            <div />
            <HudKey k="A" on={shown.has('A')} />
            <HudKey k="S" on={shown.has('S')} />
            <HudKey k="D" on={shown.has('D')} />
          </div>

          <div className="pointer-events-auto w-44 px-1 pt-0.5">
            <div className="mb-1 flex items-baseline justify-between text-[11px]">
              <span className="text-white/70">前後の速さ</span>
              <span className="font-mono font-bold text-cyan-300">{speed.toFixed(2)} m/s</span>
            </div>
            <input
              type="range"
              min={LINEAR_MIN}
              max={LINEAR_MAX}
              step={LINEAR_STEP}
              value={speed}
              aria-label="前後の速さ"
              onChange={(e) => setLinear(clampLinear(Number(e.target.value)))}
              onMouseUp={(e) => e.currentTarget.blur()} // フォーカスが残ると SPACE の緊急停止に干渉するので外す
              onKeyUp={(e) => e.currentTarget.blur()}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-white/25 accent-cyan-400"
            />
            <div className="mt-1 flex justify-between font-mono text-[9px] text-white/50">
              <span>{LINEAR_MIN.toFixed(2)}</span>
              <span>{((LINEAR_MIN + LINEAR_MAX) / 2).toFixed(2)}</span>
              <span>{LINEAR_MAX.toFixed(2)}</span>
            </div>
            {/* 曲がる速さは3段階（REMOTE-071） */}
            <div className="mt-2 mb-1 text-[11px] text-white/70">曲がる速さ</div>
            <div className="flex gap-1">
              {TURN_SPEEDS.map((t, i) => (
                <button
                  key={t.label}
                  type="button"
                  title={`${t.angular} rad/s`}
                  aria-pressed={turn === i}
                  onClick={(e) => {
                    setTurn(i);
                    e.currentTarget.blur(); // フォーカスが残ると SPACE の緊急停止に干渉するので外す
                  }}
                  className={cx('flex-1 rounded px-1 py-0.5 text-[11px]', turn === i ? 'bg-cyan-400 font-bold text-slate-900' : 'bg-white/15 text-white hover:bg-white/25')}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 中央：スピードメーター・加速／後退（左右の操舵バーは出さない） */}
        <div className={cx(GLASS, 'flex items-end gap-3 px-3 py-2')}>
          <VBar value={linear > 0 ? linear / LINEAR_MAX : 0} className="bg-emerald-400" label="W" />
          <div className="w-44">
                     <svg viewBox="0 0 200 112" className="w-full" aria-label="指令の速さのメーター（想定）">
              <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth={10} strokeLinecap="round" />
              <path d="M 20 100 A 80 80 0 0 1 180 100" pathLength={100} strokeDasharray={`${frac * 100} 100`} fill="none" stroke={gaugeColor} strokeWidth={10} strokeLinecap="round" />
              <line x1={100} y1={100} x2={needle.x} y2={needle.y} stroke="#fff" strokeWidth={3} strokeLinecap="round" />
              <circle cx={100} cy={100} r={5} fill="#fff" />
              {active && cmdFrac > 0 && <circle cx={mark.x} cy={mark.y} r={4} fill="#fbbf24" />}
            </svg>
            <div className="text-center text-xs font-bold">
              <span className="mr-1 text-base">{active ? label.arrow : '■'}</span>
              {active ? label.text : '操縦待ち'}
            </div>
          </div>
          <VBar value={linear < 0 ? -linear / LINEAR_MAX : 0} className="bg-amber-400" label="S" />
        </div>

        {/* 右：緊急停止 */}
        <button
          type="button"
          disabled={!v.online || v.status === 'ERROR'}
          onClick={(e) => {
            estop(v.id);
            e.currentTarget.blur(); // フォーカスが残ると SPACE の動きが変わるので外す
          }}
          className="pointer-events-auto flex h-24 w-32 shrink-0 flex-col items-center justify-center gap-0.5 rounded-2xl bg-red-600 text-white shadow-[0_0_0_3px_rgba(220,38,38,0.35)] hover:bg-red-700 active:scale-95 disabled:cursor-not-allowed disabled:bg-red-300 disabled:shadow-none dark:disabled:bg-red-950"
        >
          <span className="text-base font-extrabold tracking-wider">{v.status === 'ERROR' ? '停止中' : '■ 緊急停止'}</span>
          <span className="text-[11px] font-normal opacity-80">SPACE</span>
        </button>
      </div>
    </div>
  );
}