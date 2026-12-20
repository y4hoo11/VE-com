// 運行モニター（ホーム）：上部サマリー＋地図＋車両一覧＋最新のログ。普段開いておく画面
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { COL, PAUSED_COL, PHASE, rosModeText, ST, TS, type Vehicle } from '../../shared/store/data';
import { hasMap, MAP } from '../../shared/store/map';
import { estop, openLog, openVehicle, pickMap, S, task, toggleView, useStore } from '../../shared/store/store';
import { MapView } from '../map/MapView';
import { Bar, Btn, Card, LvChip, Tag, VChip } from '../../shared/ui/ui';
import { BatteryGauge, LOW_BATTERY } from './BatteryGauge';
import { cx, fmtNum, fmtPct, fmtT } from '../../shared/ui/uiUtils';

export function Monitor() {
  const s = useStore();

  const idleCount = s.vehicles.filter((v) => v.online && v.status === 'IDLE').length;
  const lowCount = s.vehicles.filter((v) => v.battery != null && v.battery <= LOW_BATTERY).length;
  const errorCount = s.vehicles.filter((v) => v.status === 'ERROR').length;

  return (
    <div className="h-full overflow-auto p-3">
      {/* VehicleDetail.tsx と同じ max-w-7xl でワイド画面時の広がりすぎを防ぐ */}
      <div className="mx-auto flex max-w-7xl flex-col gap-3">
        {/* 上部ヘッダー：タイトルと全体の稼働サマリー */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h1 className="m-0 text-xl font-bold">運行モニター</h1>
            <p className="m-0 mt-0.5 text-xs text-slate-500">全体の稼働状況と異常を確認。個別の確認・操作は車両をクリックして詳細へ</p>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs text-slate-500">全車両</span>
              <span className="text-2xl font-bold tabular-nums">{s.vehicles.length}</span>
              <span className="text-xs text-slate-500">台</span>
            </div>

            <div className="h-7 w-px bg-slate-200 dark:bg-slate-700" />

            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full" style={{ background: COL.IDLE }} />
              <span className="text-xs text-slate-500">待機中</span>
              <span className="text-2xl font-bold tabular-nums">{idleCount}</span>
            </div>

            <div className="h-7 w-px bg-slate-200 dark:bg-slate-700" />

            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              <span className="text-xs text-slate-500">低残量</span>
              <span className={cx('text-2xl font-bold tabular-nums', lowCount > 0 && 'text-amber-600 dark:text-amber-400')}>{lowCount}</span>
            </div>

            {errorCount > 0 && (
              <>
                <div className="h-7 w-px bg-slate-200 dark:bg-slate-700" />
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 animate-pulse rounded-full" style={{ background: COL.ERROR }} />
                  <span className="text-xs font-semibold text-red-600 dark:text-red-400">異常</span>
                  <span className="text-2xl font-bold tabular-nums text-red-600 dark:text-red-400">{errorCount}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* 中段：倉庫マップ ＋ 車両一覧 */}
        {/* body は最低 1280px なので、画面の幅によらず 2 列にする（1 列にすると高さ 58vh を 2 段で分け合い、地図が潰れる） */}
        <div className="grid h-[58vh] min-h-[460px] grid-cols-[minmax(0,1fr)_380px] gap-3">
          <Card
            title={
              <>
                倉庫マップ
                <MapSwitch />
              </>
            }
            right={<ViewSettingsMenu />}
            bodyClass="relative min-h-0 flex-1"
            className="flex flex-col"
          >
            <MapView mapKey="main" />

            <div className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-lg bg-white/85 px-3 py-2.5 backdrop-blur-sm dark:bg-slate-900/80">
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">車両ステータス</div>
              <div className="flex flex-col gap-1.5 text-xs text-slate-700 dark:text-slate-200">
                {(['RUNNING', 'IDLE', 'CHARGING', 'ERROR', 'OFFLINE'] as const).map((k) => (
                  <div key={k} className="flex items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COL[k] }} />
                    <span>{ST[k]}</span>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <Card
            title={
              <>
                車両一覧 <span className="text-xs font-normal text-slate-500">{s.vehicles.length}台</span>
              </>
            }
            right={<span className="text-[11px] font-normal text-slate-400">選択で詳細を開く</span>}
            bodyClass="min-h-0 flex-1 overflow-auto p-2.5 space-y-2"
            className="flex flex-col"
          >
            {s.vehicles.map((v) => {
              const t = task(v.taskId);
              const otherMap = !!v.mapId && v.mapId !== MAP.id;
              const sel = s.drawer?.type === 'vehicle' && s.drawer.id === v.id;
              const rm = rosModeText(v);
              const col = v.paused && v.status === 'RUNNING' ? PAUSED_COL : COL[v.status]; // 地図の車両と同じ色
              const lowBattery = v.battery != null && v.battery <= LOW_BATTERY;

              return (
                <div
                  key={v.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openVehicle(v.id)}
                  onKeyDown={(e) => e.key === 'Enter' && openVehicle(v.id)}
                  style={{ borderColor: col }}
                  className={cx(
                    'cursor-pointer rounded-lg border-2 p-3 transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400',
                    sel && 'ring-2 ring-blue-300 dark:ring-blue-800',
                    v.status === 'ERROR' && 'bg-red-50/60 dark:bg-red-950/40',
                    v.status !== 'ERROR' && lowBattery && 'bg-amber-50/80 dark:bg-amber-950/30',
                    !v.online && 'border-dashed opacity-60',
                  )}
                >
                  {/* 1行目：車両名・ID・マップタグ・ステータス */}
                  <div className="flex items-center gap-2">
                    <b className="text-base">{v.name}</b>
                    <span className="text-xs text-slate-500">{v.id}</span>
                    {(otherMap || mapsInUse(s.vehicles).size > 1) && v.mapId && <Tag tone={otherMap ? 'amber' : 'gray'}>{v.mapId}</Tag>}
                    <div className="flex-1" />
                    <VChip v={v} />
                  </div>

                  {/* 2行目：バッテリー・速度・自己位置 */}
                  <div className="mt-2 flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                    <BatteryGauge value={v.battery} />
                    <span className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
                    <span className="tabular-nums">{v.online ? fmtNum(v.speed, 1, ' m/s') : '—'}</span>
                    <span className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
                    <span className="tabular-nums">自己位置 {v.online && v.loc != null ? `${Math.round(v.loc * 100)}%` : '—'}</span>
                  </div>

                  {/* 3行目：タスク進捗 または 移動先 */}
                  <div className="mt-2 text-xs">
                    {t ? (
                      <>
                        <div className="mb-1 truncate font-medium">
                          {t.title} <span className="font-normal text-slate-500">{t.start} → {t.target}</span>
                        </div>
                        <Bar value={t.progress} />
                        <div className="mt-1 text-slate-500">
                          {v.paused ? '一時停止中' : v.phase ? PHASE[v.phase] : TS[t.status]} ・ 進捗 {fmtPct(t.progress)}
                        </div>
                      </>
                    ) : v.mode === 'GOTO' ? (
                      <span className="text-slate-500">→ {v.goal} へ移動中</span>
                    ) : (
                      <span className="text-slate-400">タスクなし</span>
                    )}
                  </div>

                  {/* 警告・エラーメッセージ */}
                  {!v.err && rm?.tone === 'warn' && (
                    <div className="mt-2 truncate text-xs font-semibold text-amber-700 dark:text-amber-400">
                      ⏸ {rm.label}
                      {rm.note && `（${rm.note}）`}
                    </div>
                  )}
                  {v.err && <div className="mt-2 truncate text-xs font-semibold text-red-600">⚠ {v.err.reason}</div>}

                  {/* フッター：緊急停止ボタンと詳細リンク表示 */}
                  <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400">クリックで詳細・操作 ›</span>
                    <Btn
                      size="sm"
                      variant="dangerO"
                      disabled={v.status === 'ERROR'} // 通信断でも押せる（届くまで運行管理システムが送り直す。SAFETY-057）
                      onClick={(e) => {
                        e.stopPropagation();
                        estop(v.id);
                      }}
                    >
                      ■ 停止
                    </Btn>
                  </div>
                </div>
              );
            })}
          </Card>
        </div>

        {/* 下段：最新のログ */}
        <Card
          title="最新のログ"
          right={
            <Link to="/logs" className="text-xs font-normal text-blue-600 hover:underline">
              記録をすべて見る
            </Link>
          }
          bodyClass="max-h-52 overflow-auto"
        >
          <table className="w-full text-sm">
            <tbody>
              {s.logs.slice(0, 8).map((l) => (
                <tr key={l.id} className="cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800" onClick={() => openLog(l.id)}>
                  <td className="w-32 px-4 py-1.5 whitespace-nowrap text-slate-500">{fmtT(l.at)}</td>
                  <td className="w-16 py-1.5">
                    <LvChip l={l.level} />
                  </td>
                  <td className="w-24 py-1.5 text-slate-500">{l.vid ?? 'システム'}</td>
                  <td className="py-1.5">{l.message}</td>
                </tr>
              ))}
              {!s.logs.length && (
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
// 表示設定ドロップダウン（経路・地点名・グリッドをトグルスイッチで切り替え）
// ---------------------------------------------------------------
const VIEW_OPTIONS: { key: keyof typeof S.view; label: string }[] = [
  { key: 'path', label: '経路' },
  { key: 'labels', label: '地点名' },
  { key: 'grid', label: '方眼（1 m）' },
];

function ViewSettingsMenu() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // メニュー外クリックで閉じる
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);


  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'flex items-center gap-2.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
          open
            ? 'border-slate-400 bg-slate-100 text-slate-900 dark:border-slate-500 dark:bg-slate-800 dark:text-slate-100'
            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
        )}
      >
        <span>表示設定</span>
        <span className={cx('text-[10px] text-slate-400 transition-transform duration-150', open && 'rotate-180')}>⌄</span>
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-800">
          <div className="flex flex-col gap-1">
            {VIEW_OPTIONS.map(({ key, label }) => {
              const checked = s.view[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  onClick={() => toggleView(key)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700/70"
                >
                  <span>{label}</span>
                  {/* トグルスイッチ（ONで緑・白丸が右へスライド） */}
                  <span
                    className={cx(
                      'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150',
                      checked ? 'bg-green-500' : 'bg-slate-300 dark:bg-slate-600',
                    )}
                  >
                    <span
                      className={cx(
                        'inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform duration-150',
                        checked ? 'translate-x-[18px]' : 'translate-x-[3px]',
                      )}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// 車両が使っている地図ごとの車両（地図が分からない車両は入れない）
function mapsInUse(vs: Vehicle[]) {
  const m = new Map<string, Vehicle[]>();
  vs.forEach((v) => {
    if (v.mapId) m.set(v.mapId, [...(m.get(v.mapId) ?? []), v]);
  });
  return m;
}

// 地図の見出し：ドロップダウンメニューから切り替えられる地図一覧（台数つき）
function MapSwitch() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const used = mapsInUse(s.vehicles);
  const ids = used.has(MAP.id) ? [...used.keys()] : [MAP.id, ...used.keys()];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  if (ids.length === 0) return null;

  const currentCount = used.get(MAP.id)?.length ?? 0;

  return (
    <div ref={wrapRef} className="relative font-normal">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'flex min-w-[168px] items-center justify-between gap-3 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
          open
            ? 'border-slate-400 bg-slate-100 text-slate-900 dark:border-slate-500 dark:bg-slate-800 dark:text-slate-100'
            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
        )}
      >
        <span>
          {MAP.id}（{currentCount}台）
        </span>
        <span className={cx('text-[10px] text-slate-400 transition-transform duration-150', open && 'rotate-180')}>⌄</span>
      </button>

      {open && (
        <div className="absolute left-0 z-30 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-800">
          <div className="flex flex-col gap-0.5">
            {ids.map((id) => {
              const on = id === MAP.id;
              const n = used.get(id)?.length ?? 0;
              const available = hasMap(id);
              return (
                <button
                  key={id}
                  type="button"
                  disabled={!available}
                  title={available ? undefined : 'Web に入っていない地図です。Web を起動し直してください'}
                  onClick={() => {
                    pickMap(id);
                    setOpen(false);
                  }}
                  className={cx(
                    'flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                    on
                      ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700/70',
                  )}
                >
                  <span>
                    {id}（{n}台）
                  </span>
                  {!available ? (
                    <span className="text-[10px] text-slate-400">未読込</span>
                  ) : on ? (
                    <span className="text-blue-600 dark:text-blue-400">✓</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}