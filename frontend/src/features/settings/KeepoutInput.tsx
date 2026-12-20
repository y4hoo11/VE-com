// 立入禁止エリアの入力と表示（spec/settings/change-requests.feature の SETTINGS-113・114。2026-12-19 に決めた）
// - 使用する地図の上をドラッグして四角を描くと、x・y の数値（m、地図の座標）が欄に入る。数値を直せば四角も動く
// - 四角は地図の軸にそったものだけ。いくつでも足せる。今あるエリアは、地図の上で押すと「消す」に切り替わる（もう一度押すと戻る）
// - 希望する値は、地図ごとの四角の一覧（packages/domain の formatKeepout）。ほかの地図のエリアはそのまま残す
// - 足すだけなら L2、消すものがあれば L3。危険度は呼ぶ側が rankOf（運行管理システムと同じ changeRank）で決める
import { useRef, useState, type PointerEvent } from 'react';
import { formatKeepout, parseKeepout, type KeepoutAreas, type KeepoutRect } from '@ve-con/domain';
import { fmtRect } from '../../shared/store/data';
import { mapApi } from '../../shared/store/map';
import { Btn, inputCls } from '../../shared/ui/ui';
import { cx } from '../../shared/ui/uiUtils';

type Row = { x1: string; y1: string; x2: string; y2: string };
type Pt = { x: number; y: number };

const round2 = (v: number) => Math.round(v * 100) / 100;
const rowOf = (r: KeepoutRect): Row => ({ x1: String(r.x1), y1: String(r.y1), x2: String(r.x2), y2: String(r.y2) });
// 空の欄は NaN にする（値のチェックが「四角で指定してください」と断る）
const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
const rectOf = (r: Row): KeepoutRect => ({ x1: num(r.x1), y1: num(r.y1), x2: num(r.x2), y2: num(r.y2) });
const okRect = (r: KeepoutRect) => [r.x1, r.y1, r.x2, r.y2].every(Number.isFinite) && r.x1 < r.x2 && r.y1 < r.y2;
const same = (a: KeepoutRect, b: KeepoutRect) => a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2;

const TONE = {
  keep: { stroke: '#dc2626', fill: 'rgba(220,38,38,0.22)', dash: undefined },
  remove: { stroke: '#dc2626', fill: 'rgba(220,38,38,0.05)', dash: '12 8' },
  add: { stroke: '#d97706', fill: 'rgba(245,158,11,0.32)', dash: undefined },
} as const;

/** 地図の上に四角を描く。onPick を渡すとドラッグで四角を描け、onToggle を渡すと今あるエリアを押して切り替えられる */
function KeepoutMap({ mapId, shapes, onPick, onToggle }: { mapId: string; shapes: { rect: KeepoutRect; tone: keyof typeof TONE; label?: string; index?: number }[]; onPick?: (r: KeepoutRect) => void; onToggle?: (index: number) => void }) {
  const api = mapApi(mapId);
  const m = api.info;
  const W = m.width * 100;
  const H = m.height * 100;
  const X = (x: number) => (x - m.originX) * 100;
  const Y = (y: number) => (m.originY + m.height - y) * 100;
  const k = Math.max(1, Math.max(m.width, m.height) / 16);
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ from: Pt; to: Pt } | null>(null);

  // 画面の位置 → 地図の座標 [m]（地図の外は端にそろえる）
  const toMap = (e: PointerEvent): Pt | null => {
    const svg = ref.current;
    const ctm = svg?.getScreenCTM?.();
    if (!svg || !ctm) return null;
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(ctm.inverse());
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    return { x: round2(clamp(q.x / 100 + m.originX, m.originX, m.originX + m.width)), y: round2(clamp(m.originY + m.height - q.y / 100, m.originY, m.originY + m.height)) };
  };
  const box = (a: Pt, b: Pt): KeepoutRect => ({ x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) });

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!onPick) return;
    const p = toMap(e);
    if (!p) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ from: p, to: p });
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const p = toMap(e);
    if (p) setDrag({ ...drag, to: p });
  };
  const onUp = () => {
    if (!drag) return;
    const r = box(drag.from, drag.to);
    setDrag(null);
    // 押しただけ（大きさが地図の1マスに満たない）なら描かない
    if (r.x2 - r.x1 >= m.resolution && r.y2 - r.y1 >= m.resolution) onPick?.(r);
  };

  const draw = (r: KeepoutRect, tone: keyof typeof TONE) => ({ x: X(r.x1), y: Y(r.y2), width: (r.x2 - r.x1) * 100, height: (r.y2 - r.y1) * 100, stroke: TONE[tone].stroke, fill: TONE[tone].fill, strokeDasharray: TONE[tone].dash ? TONE[tone].dash.split(' ').map((n) => Number(n) * k).join(' ') : undefined, strokeWidth: 4 * k });

  return (
    <svg
      ref={ref}
      role="img"
      aria-label={`地図 ${m.id}`}
      viewBox={`0 0 ${W} ${H}`}
      className={cx('block max-h-[360px] w-full rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900', onPick && 'cursor-crosshair touch-none')}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => setDrag(null)}
    >
      <image href={api.image()} x={0} y={0} width={W} height={H} preserveAspectRatio="none" style={{ imageRendering: 'pixelated' }} />
      {shapes.map((s, i) => {
        const toggle = onToggle && s.index !== undefined ? () => onToggle(s.index!) : undefined;
        return (
          <g key={i}>
            <rect
              {...draw(s.rect, s.tone)}
              role={toggle ? 'button' : undefined}
              aria-label={toggle ? `立入禁止エリア ${fmtRect(s.rect)}` : undefined}
              aria-pressed={toggle ? s.tone === 'remove' : undefined}
              className={toggle ? 'cursor-pointer' : undefined}
              onPointerDown={toggle ? (e) => e.stopPropagation() : undefined}
              onClick={toggle}
            />
            {s.label && (
              <text x={X(s.rect.x1) + 8 * k} y={Y(s.rect.y2) + 26 * k} fontSize={22 * k} fontWeight={700} fill={TONE[s.tone].stroke} stroke="white" strokeWidth={5 * k} paintOrder="stroke" pointerEvents="none">
                {s.label}
              </text>
            )}
          </g>
        );
      })}
      {drag && <rect {...draw(box(drag.from, drag.to), 'add')} pointerEvents="none" />}
    </svg>
  );
}

/** 今の値と希望する値を比べて、残る・消す・足す四角に分ける（その地図だけ） */
function diffOn(mapId: string, before: KeepoutAreas, after: KeepoutAreas) {
  const b = before[mapId] ?? [];
  const a = after[mapId] ?? [];
  return {
    keep: b.filter((r) => a.some((x) => same(x, r))),
    remove: b.filter((r) => !a.some((x) => same(x, r))),
    add: a.filter((r) => !b.some((x) => same(x, r))),
  };
}

/**
 * 立入禁止エリアの「今 → 希望」。readOnly なら表示だけ（申請の確認・反映の画面）。
 * cur は今の値、mapId は使用する地図、value は希望する値（まだ何も変えていなければ空）
 */
export function KeepoutInput({ cur, mapId, value, onChange, readOnly }: { cur: string; mapId: string; value: string; onChange?: (v: string) => void; readOnly?: boolean }) {
  const before = parseKeepout(cur);
  const legacy = before === null; // 前の作りの自由文（地図に示せない）
  const curAreas = before ?? {};

  if (readOnly) {
    const after = parseKeepout(value) ?? {};
    // 変わった地図を示す（無ければ使用する地図）
    const changed = [...new Set([...Object.keys(curAreas), ...Object.keys(after)])].find((id) => {
      const d = diffOn(id, curAreas, after);
      return d.remove.length || d.add.length;
    });
    const id = changed ?? mapId;
    const d = diffOn(id, curAreas, after);
    return (
      <div className="space-y-2">
        {legacy && <LegacyNote cur={cur} />}
        <KeepoutMap mapId={id} shapes={[...d.keep.map((rect) => ({ rect, tone: 'keep' as const })), ...d.remove.map((rect) => ({ rect, tone: 'remove' as const, label: '消す' })), ...d.add.map((rect) => ({ rect, tone: 'add' as const, label: '足す' }))]} />
        <DiffList mapId={id} add={d.add} remove={d.remove} />
      </div>
    );
  }
  return <KeepoutEditor cur={cur} curAreas={curAreas} legacy={legacy} mapId={mapApi(mapId).info.id} onChange={onChange} />;
}

function KeepoutEditor({ cur, curAreas, legacy, mapId, onChange }: { cur: string; curAreas: KeepoutAreas; legacy: boolean; mapId: string; onChange?: (v: string) => void }) {
  const existing = curAreas[mapId] ?? [];
  const [removed, setRemoved] = useState<number[]>([]);
  const [rows, setRows] = useState<Row[]>([]);

  // 変えたら、希望する値を作って返す（何も変えていなければ空）
  const update = (nextRemoved: number[], nextRows: Row[]) => {
    setRemoved(nextRemoved);
    setRows(nextRows);
    if (!nextRemoved.length && !nextRows.length) return onChange?.('');
    const kept = existing.filter((_, i) => !nextRemoved.includes(i));
    onChange?.(formatKeepout({ ...curAreas, [mapId]: [...kept, ...nextRows.map(rectOf)] }));
  };
  const toggle = (i: number) => update(removed.includes(i) ? removed.filter((x) => x !== i) : [...removed, i], rows);
  const setCell = (i: number, f: keyof Row, v: string) => update(removed, rows.map((r, j) => (j === i ? { ...r, [f]: v } : r)));

  const shapes = [
    ...existing.map((rect, index) => (removed.includes(index) ? { rect, tone: 'remove' as const, label: '消す', index } : { rect, tone: 'keep' as const, index })),
    ...rows.map(rectOf).filter(okRect).map((rect) => ({ rect, tone: 'add' as const, label: '足す' })),
  ];
  const cell = (i: number, f: keyof Row, label: string) => (
    <label className="flex items-center gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      <input type="number" step={0.05} aria-label={`足す四角${i + 1}の${label}`} className={cx(inputCls, 'w-20! py-1')} value={rows[i][f]} onChange={(e) => setCell(i, f, e.target.value)} />
    </label>
  );

  return (
    <div className="space-y-2">
      {legacy && <LegacyNote cur={cur} />}
      <div className="text-xs text-slate-500">
        地図 <b>{mapId}</b>（使用する地図）の上をドラッグして、足すエリアの四角を描いてください。今あるエリア（赤）は、押すと「消す」に切り替わります。足すだけなら L2、消すものがあれば L3 の申請になります。
      </div>
      <KeepoutMap mapId={mapId} shapes={shapes} onPick={(r) => update(removed, [...rows, rowOf(r)])} onToggle={toggle} />
      {rows.length > 0 && (
        <div className="space-y-1.5">
          {rows.map((r, i) => (
            <div key={i} className={cx('flex flex-wrap items-center gap-2 rounded-md px-2 py-1', okRect(rectOf(r)) ? 'bg-amber-50 dark:bg-amber-950/30' : 'bg-red-50 dark:bg-red-950/30')}>
              <span className="text-xs font-bold text-amber-700 dark:text-amber-300">足す {i + 1}</span>
              {cell(i, 'x1', 'x の始まり')}
              {cell(i, 'x2', 'x の終わり')}
              {cell(i, 'y1', 'y の始まり')}
              {cell(i, 'y2', 'y の終わり')}
              <span className="text-xs text-slate-500">m</span>
              <Btn size="sm" variant="ghost" onClick={() => update(removed, rows.filter((_, j) => j !== i))}>
                やめる
              </Btn>
            </div>
          ))}
        </div>
      )}
      <DiffList mapId={mapId} add={[]} remove={existing.filter((_, i) => removed.includes(i))} />
    </div>
  );
}

function DiffList({ mapId, add, remove }: { mapId: string; add: KeepoutRect[]; remove: KeepoutRect[] }) {
  if (!add.length && !remove.length) return null;
  return (
    <ul className="space-y-0.5 text-sm">
      {add.map((r, i) => (
        <li key={`a${i}`}>
          <b className="text-amber-700 dark:text-amber-300">足す</b> {mapId}：{fmtRect(r)}
        </li>
      ))}
      {remove.map((r, i) => (
        <li key={`r${i}`}>
          <b className="text-red-600 dark:text-red-400">消す</b> {mapId}：{fmtRect(r)}
        </li>
      ))}
    </ul>
  );
}

// 前の作りで保存した自由文は地図に示せないので、そのまま見せる。変えると置き換わる（消すことになるので L3）
function LegacyNote({ cur }: { cur: string }) {
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
      今の値は、前の形（文）で保存されています：「{cur}」。地図には示せません。変えると、この文は地図の上のエリアに置き換わります（消すことになるので L3 の申請になります）。
    </div>
  );
}
