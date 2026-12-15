// 車両詳細ページ：カメラと物理センサーを並べて映す。手動操縦（WASD）もここに置く
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { isRecoverableEmergencyCode } from '@ve-con/domain';
import { canOperate, closeDrawer, manualDrive, manualDriveEnd, manualDriveStart, nav, openLog, S, toast, useStore, veh } from '../../shared/store/store';
import type { Vehicle } from '../../shared/store/data';
import { VehiclePanel } from './Drawer';
import { Camera } from './Camera';
import { MapView } from '../map/MapView';
import { SonarView } from './SonarView';
import { DRIVE_SEND_MS, LINEAR_DEFAULT, LINEAR_MAX, LINEAR_MIN, LINEAR_STEP, TURN_DEFAULT, TURN_SPEEDS, clampLinear, driveVelocity, type DriveKey } from './manualDriveSpeed';
import { Btn, Card, LvChip, Tag, VChip } from '../../shared/ui/ui';
import { cx, fmtT } from '../../shared/ui/uiUtils';

export function VehicleDetail() {
  const { id } = useParams();
  const s = useStore();
  const v = veh(id);
  // 車両のドロワーは詳細ページと中身が重なるので閉じる
  useEffect(() => {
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
        {/* 上段：カメラと、その横に物理センサー（操縦しながら両方を見られるように） */}
        {/* 高さは画面の 4 割ほどに抑える（下の手動操縦・状態が、スクロールしなくても見え始めるように） */}
        <div className="grid h-[42vh] min-h-72 grid-cols-[minmax(0,1fr)_360px] gap-3">
          <Card
            title={
              <>
                カメラ映像
              </>
            }
          >
            <Camera v={v} />
          </Card>
          <Card
            title={
              <>
                物理センサー<span className="text-xs font-normal text-slate-500">アラウンドビュー（LiDAR）</span> {s.demo && <Tag tone="amber">デモ表示</Tag>}
              </>
            }
            bodyClass="min-h-0 flex-1"
            className="flex flex-col"
          >
            <SonarView v={v} />
          </Card>
        </div>

        <ManualDrive key={v.id} v={v} />

        {/* 下段：状態と操作（位置・自己位置の確かさなど）と、その横に地図 */}
        <div className="grid grid-cols-[minmax(0,1fr)_360px] gap-3">
          {/* 横に広いので、中身を 2 列に流す（1 列だと縦に長くなりすぎる） */}
          <Card title="状態と操作" bodyClass="columns-2 gap-8 p-4 [&>*]:mb-4 [&>*]:break-inside-avoid">
            <VehiclePanel v={v} />
          </Card>
          <Card title="位置" bodyClass="relative min-h-64 flex-1" className="flex flex-col">
            <MapView mapKey="detail" focusId={v.id} />
          </Card>
        </div>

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
  );
}

// ---------------------------------------------------------------
// 手動操縦（WASD）。「操縦を始める」を押してから、キーを押している間だけ動く。
// 離す・別のウィンドウに移る・ページを離れると止まる。SPACE は緊急停止
// ---------------------------------------------------------------
const KEY_OF: Record<string, DriveKey> = { KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D' };
// 前後の速さはスライダー、曲がる速さは3段階（manualDriveSpeed.ts。REMOTE-031・071）

// 自動で戻る異常（自己位置を見失った・障害物で進めないなど。SAFETY-020）は、手で動かして立て直せるよう、操縦は許す

// 車両の側で操縦できなくなった（通信断・解除の要る異常停止中）理由
function whyVehicleDown(v: Vehicle) {
  if (!v.online) return '通信断の車両は操縦できません';
  if (v.status === 'ERROR' && !(v.err && !v.err.latched && isRecoverableEmergencyCode(v.err.code))) {
    return '異常停止中は操縦できません（先に緊急状態を解除してください）';
  }
  return null;
}

function whyCannotDrive(v: Vehicle) {
  const down = whyVehicleDown(v);
  if (down) return down;
  if (v.taskId) return 'タスクを実行中は操縦できません（先にタスクを中止してください）';
  if (v.mode === 'GOTO') return '地点へ移動中は操縦できません';
  return null;
}

export function ManualDrive({ v }: { v: Vehicle }) {
  useStore();
  const [armed, setArmed] = useState(false);
  const [keys, setKeys] = useState<Set<DriveKey>>(new Set());
  const [linear, setLinear] = useState(LINEAR_DEFAULT);
  const [turn, setTurn] = useState(TURN_DEFAULT);
  const reason = whyCannotDrive(v);
  // 操縦中に車両が通信断・異常停止中になったら、速さを送るのをやめて理由を示す（REMOTE-065）。
  // 操縦を終えて記録するのは運行管理システム（REMOTE-064）なので、画面からは止まる指示も終わりの知らせも送らない。
  // 「操縦中」の印も外す（車両が戻っても、始める操作をするまで操縦は始まらない）
  if (armed && whyVehicleDown(v)) {
    setArmed(false);
    setKeys(new Set());
  }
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
      // 車両が通信断・異常停止中になって終わったときは、何も送らない（上の REMOTE-065。終えるのは運行管理システム）
      const now = veh(v.id);
      if (now && whyVehicleDown(now)) {
        movingRef.current = false;
        return;
      }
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
  return (
    <Card
      title={
        <>
          手動操縦 {S.demo && <Tag tone="blue">デモ</Tag>}
        </>
      }
      right={
        canOperate() && (
          <Btn size="sm" variant={active ? 'danger' : 'pri'} disabled={!!reason && !armed} title={reason ?? undefined} onClick={toggle}>
            {active ? '■ 操縦をやめる' : '▶ 操縦を始める'}
          </Btn>
        )
      }
      bodyClass="p-4"
    >
      <div className="flex items-center gap-6">
        <div className={cx('grid grid-cols-3 gap-1.5', !active && 'opacity-40')}>
          <div />
          <Key k="W" on={shown.has('W')} />
          <div />
          <Key k="A" on={shown.has('A')} />
          <Key k="S" on={shown.has('S')} />
          <Key k="D" on={shown.has('D')} />
        </div>
        <div className="space-y-2 text-sm">
          {!canOperate() ? (
            <p className="m-0 text-slate-500">閲覧のみの権限では操縦できません。</p>
          ) : reason ? (
            <p className="m-0 text-slate-500">{reason}</p>
          ) : active ? (
            <p className="m-0">
              <b>W</b> 前進 ・ <b>S</b> 後退 ・ <b>A</b> / <b>D</b> 左右に曲がる（<b>W・S と一緒に押す</b>。車なのでその場では回れません）。キーを<b>押している間だけ</b>動きます。
              <span className="text-red-600"> SPACE で緊急停止。</span>
            </p>
          ) : (
            <p className="m-0 text-slate-500">「操縦を始める」を押すと、WASD キーで動かせます。</p>
          )}
          <label className="flex items-center gap-2">
            <span className="text-xs text-slate-500">前後の速さ</span>
            <input
              type="range"
              min={LINEAR_MIN}
              max={LINEAR_MAX}
              step={LINEAR_STEP}
              value={linear}
              onChange={(e) => setLinear(clampLinear(Number(e.currentTarget.value)))}
              // 選び終わったらフォーカスを外す（入力欄にフォーカスがあると WASD・SPACE が効かない）
              onPointerUp={(e) => e.currentTarget.blur()}
              className="w-40"
            />
            <span className="w-16 text-xs tabular-nums">{linear.toFixed(2)} m/s</span>
          </label>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500">曲がる速さ</span>
            {TURN_SPEEDS.map((t, i) => (
              <button
                key={t.label}
                type="button"
                onClick={(e) => {
                  setTurn(i);
                  e.currentTarget.blur();
                }}
                className={cx('rounded border px-2 py-0.5 text-xs', turn === i ? 'border-blue-500 bg-blue-50 font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300' : 'border-slate-300 dark:border-slate-600')}
              >
                {t.label}（{t.angular} rad/s）
              </button>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

function Key({ k, on }: { k: string; on?: boolean }) {
  return (
    <div className={cx('flex h-11 w-11 items-center justify-center rounded-md border-2 font-bold', on ? 'border-blue-500 bg-blue-500 text-white' : 'border-slate-300 dark:border-slate-600')}>
      {k}
    </div>
  );
}

// カメラ映像を新規ファイルに移行