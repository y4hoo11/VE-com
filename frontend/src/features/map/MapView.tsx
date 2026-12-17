// 地図（SVG）。車両・経路・地点を描き、地図の操作モード（移動先・現在地の指定）も受け持つ
// ズーム：右下のボタン（＋ － ⤢）。拡大中は何もない所をドラッグして動かす
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { COL, PAUSED_COL, WAYPOINTS, wpByName, type Pt } from '../../shared/store/data';
import { MAP, MAP_IMAGE, type MapInfo } from '../../shared/store/map';
import { askGoto, cancelMapMode, closePop, mapModeClick, nearestWp, setMapCursor, togglePop, useStore, veh } from '../../shared/store/store';
import { cx } from '../../shared/ui/uiUtils';
import type { MarkerDraft } from './markers';
import type { WaypointDraft } from './waypoints';
import { labelRows } from './vehicleLabels';

// 車両の見た目（ログイン画面の AGV と同じ形。原点が中心で、前方が +x）
// 前方のセンサーと中央の点だけ、車両の状態の色にする
function AgvIcon({ color }: { color: string }) {
  return (
    <g>
      {/* タイヤ */}
      <rect x={-26} y={-22} width={12} height={5} rx={1.5} fill="#1b1c20" />
      <rect x={14} y={-22} width={12} height={5} rx={1.5} fill="#1b1c20" />
      <rect x={-26} y={17} width={12} height={5} rx={1.5} fill="#1b1c20" />
      <rect x={14} y={17} width={12} height={5} rx={1.5} fill="#1b1c20" />
      {/* 車体と荷台 */}
      <rect x={-36} y={-16} width={72} height={32} rx={8} fill="#3a3d45" stroke="#4d505a" strokeWidth={1.5} />
      <rect x={-27} y={-11} width={40} height={22} rx={4} fill="#2b2d33" stroke="#4d505a" />
      {/* 前方のセンサーと点（状態の色） */}
      <rect x={30} y={-12} width={5} height={24} rx={2} fill={color} />
      <circle cx={22} cy={0} r={2.5} fill={color} />
    </g>
  );
}

// マーカーの見た目（四角と、向きの線。壁なら表が向いている向き、床なら上辺の向き）。
// tone: set = 登録してあるもの（紫）、draft = 置こうとしているもの（琥珀色）、ghost = 置く場所を選んでいる間のカーソルの位置（薄い琥珀色）
const MARKER_TONE = {
  set: { line: '#7c3aed', edge: '#6d28d9', fill: '#8b5cf6' },
  draft: { line: '#d97706', edge: '#b45309', fill: '#f59e0b' },
  ghost: { line: '#d97706', edge: '#b45309', fill: '#f59e0b' },
} as const;
function MarkerGlyph({ x, y, mount, yawDeg, k, tone, label, showYaw }: { x: number; y: number; mount: 'wall' | 'floor'; yawDeg?: number; k: number; tone: keyof typeof MARKER_TONE; label: string; showYaw?: boolean }) {
  const c = MARKER_TONE[tone];
  const r = 14 * k;
  const len = 40 * k;
  const rad = ((yawDeg ?? 0) * Math.PI) / 180;
  const tip = { x: x + Math.cos(rad) * len, y: y - Math.sin(rad) * len };
  return (
    <g opacity={tone === 'ghost' ? 0.5 : 1}>
      {yawDeg !== undefined && <line x1={x} y1={y} x2={tip.x} y2={tip.y} stroke={c.line} strokeWidth={5 * k} />}
      {yawDeg !== undefined && tone !== 'set' && <circle cx={tip.x} cy={tip.y} r={6 * k} fill={c.line} />}
      <rect x={x - r} y={y - r} width={r * 2} height={r * 2} stroke={c.edge} fill={mount === 'wall' ? c.fill : 'white'} strokeWidth={4 * k} strokeDasharray={tone === 'ghost' ? `${6 * k} ${4 * k}` : undefined} />
      <text x={x} y={y - 26 * k} textAnchor="middle" fontSize={22 * k} fontWeight={700} fill={c.edge} stroke="white" strokeWidth={5 * k} paintOrder="stroke">
        {label}
      </text>
      {showYaw && (
        <text x={x} y={y + 44 * k} textAnchor="middle" fontSize={20 * k} fontWeight={700} fill={c.edge} stroke="white" strokeWidth={5 * k} paintOrder="stroke">
          {yawDeg === undefined ? '向き：まだ' : `向き ${yawDeg}°`}
        </text>
      )}
    </g>
  );
}

// 置こうとしている地点の見た目（登録してある地点と同じ丸を琥珀色で描き、名前と向きの線を添える）。
// tone: draft = 置こうとしているもの、ghost = 置く場所を選んでいる間のカーソルの位置（薄く、向きは描かない）
function WaypointGlyph({ x, y, k, tone, label, thetaDeg }: { x: number; y: number; k: number; tone: 'draft' | 'ghost'; label: string; thetaDeg?: number }) {
  const c = MARKER_TONE[tone];
  const len = 40 * k;
  const rad = ((thetaDeg ?? 0) * Math.PI) / 180;
  const tip = { x: x + Math.cos(rad) * len, y: y - Math.sin(rad) * len };
  return (
    <g opacity={tone === 'ghost' ? 0.5 : 1}>
      {thetaDeg !== undefined && <line x1={x} y1={y} x2={tip.x} y2={tip.y} stroke={c.line} strokeWidth={5 * k} />}
      {thetaDeg !== undefined && <circle cx={tip.x} cy={tip.y} r={6 * k} fill={c.line} />}
      <circle cx={x} cy={y} r={15 * k} fill={c.fill} stroke={c.edge} strokeWidth={4 * k} strokeDasharray={tone === 'ghost' ? `${6 * k} ${4 * k}` : undefined} />
      <text x={x} y={y + 46 * k} textAnchor="middle" fontSize={22 * k} fontWeight={700} fill={c.edge} stroke="white" strokeWidth={5 * k} paintOrder="stroke">
        {label}
      </text>
    </g>
  );
}

// 表示範囲（SVG の viewBox）。FULL が全体表示
type View = { x: number; y: number; w: number; h: number };
const MAX_ZOOM = 8;
const STEP = 1.25;

// 地図の座標 [m]（Nav2 の map 座標。左下が origin）→ SVG の座標（1m = 100、上が 0）。地図が変わるたびに作り直す
function geometry(m: MapInfo) {
  const W = m.width * 100;
  const H = m.height * 100;
  const X = (x: number) => (x - m.originX) * 100;
  const Y = (y: number) => (m.originY + m.height - y) * 100;
  // 方眼（1m ごと）を引く位置
  const GRID_X = Array.from({ length: Math.floor(m.width) + 1 }, (_, i) => Math.ceil(m.originX) + i).filter((k) => k > m.originX && k < m.originX + m.width);
  const GRID_Y = Array.from({ length: Math.floor(m.height) + 1 }, (_, i) => Math.ceil(m.originY) + i).filter((k) => k > m.originY && k < m.originY + m.height);
  // 文字や印の大きさ。16m の地図を基準に、大きい地図では大きくする（縮小表示でも読めるように）
  const k = Math.max(1, Math.max(m.width, m.height) / 16);
  const pad = 40 * k;
  const full: View = { x: -pad, y: -pad, w: W + pad * 2, h: H + pad * 2 };
  return { W, H, X, Y, GRID_X, GRID_Y, full, k };
}

// 中心 (cx, cy) を固定して k 倍に拡大（k < 1 で縮小）し、地図の外に出すぎないようにする
function zoomView(full: View, v: View, k: number, cx: number, cy: number): View {
  const w = Math.min(full.w, Math.max(full.w / MAX_ZOOM, v.w / k));
  const h = (w / full.w) * full.h;
  const r = w / v.w;
  return clampView(full, { x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r, w, h });
}
function clampView(full: View, v: View): View {
  return {
    ...v,
    x: Math.min(full.x + full.w - v.w, Math.max(full.x, v.x)),
    y: Math.min(full.y + full.h - v.h, Math.max(full.y, v.y)),
  };
}

type Props = {
  mapKey: 'main' | 'detail' | 'wp';
  focusId?: string;
  wpSel?: string | null;
  onWpClick?: (name: string) => void;
  /** マーカーの位置（地図・地点の画面だけ。spec/map/marker-editing.feature） */
  markers?: { id: number; mount: 'wall' | 'floor'; x: number; y: number; yawDeg: number }[];
  markerSel?: number | null;
  onMarkerClick?: (id: number) => void;
  /** マーカーを選んでいるときに、地図のマーカー以外（何もない所・地点・車両）を押したら呼ぶ（選ぶのをやめる）。ドラッグで地図を動かしたときは呼ばない */
  onMarkerBlur?: () => void;
  /** 渡したときは、地図を押すと、その位置を返す（マーカーを置く位置を選ぶ） */
  onPickPoint?: (p: Pt) => void;
  /** 足している・直している途中のマーカー。置く姿を琥珀色で描き、置く場所を選んでいる間はカーソルの位置にも薄く描く */
  markerDraft?: MarkerDraft | null;
  /** 足している・直している途中の地点。置く姿を琥珀色で描き、置く場所を選んでいる間はカーソルの位置にも薄く描く */
  waypointDraft?: WaypointDraft | null;
};

const round2 = (v: number) => Math.round(v * 100) / 100;

export function MapView({ mapKey, focusId, wpSel, onWpClick, markers, markerSel, onMarkerClick, onMarkerBlur, onPickPoint, markerDraft, waypointDraft }: Props) {
  const s = useStore();
  const ref = useRef<SVGSVGElement>(null);
  const mm = mapKey === 'wp' ? null : s.mapMode;
  const map = MAP;
  const { W, H, X, Y, GRID_X, GRID_Y, full: FULL, k: K } = useMemo(() => geometry(map), [map]);
  // 開いたときの表示：設定「地図の表示倍率」の倍率で、地図の中心を拡大（100% = 全体）
  const START = useMemo(() => zoomView(FULL, FULL, s.mapZoom / 100, FULL.x + FULL.w / 2, FULL.y + FULL.h / 2), [FULL, s.mapZoom]);
  const [view, setView] = useState<View>(START);
  // 地図や表示倍率の設定が変わったら、開いたときの表示に戻す
  const viewKey = `${map.id}:${s.mapZoom}`;
  const [viewFor, setViewFor] = useState(viewKey);
  if (viewFor !== viewKey) {
    setViewFor(viewKey);
    setView(START);
  }
  const pan = useRef<{ px: number; py: number; v: View; scale: number } | null>(null);
  // 何もない所を押した位置（離したときに、ほとんど動いていなければ、マーカーを選ぶのをやめる）
  const blankDown = useRef<{ px: number; py: number } | null>(null);
  // 置く場所を選んでいる間の、カーソルの地図上の位置（置く姿を薄く描く）
  const [hover, setHover] = useState<Pt | null>(null);
  const zoomed = view.w < FULL.w - 0.5;

  // ズーム：右下のボタン、またはスクロール（カーソルの位置を中心に拡大・縮小）k
  const zoomBtn = (k: number) => setView((v) => zoomView(FULL, v, k, v.x + v.w / 2, v.y + v.h / 2));
  const selected = s.drawer?.type === 'vehicle' ? s.drawer.id : focusId;

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      // 詳細ページなど、ページ自体がスクロールする場所では、Ctrl を押しながらのときだけ拡大・縮小する
      if (mapKey !== 'main' && !e.ctrlKey) return;
      e.preventDefault(); // ページのスクロールを止める
      const p = svg.createSVGPoint();
      p.x = e.clientX;
      p.y = e.clientY;
      const q = p.matrixTransform(svg.getScreenCTM()!.inverse()); // カーソルの地図上の位置
      const dy = Math.max(-300, Math.min(300, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY));
      const k = Math.exp(-dy * 0.0015); // 上にスクロール＝拡大、下＝縮小
      setView((v) => zoomView(FULL, v, k, q.x, q.y));
    };
    // React の onWheel は preventDefault が効かないので、直接登録する
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [mapKey, FULL]);

  const toWorld = (e: PointerEvent): Pt => {
    const svg = ref.current!;
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: MAP.originX + q.x / 100, y: MAP.originY + MAP.height - q.y / 100 };
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const w = toWorld(e);
    if (mm) return mapModeClick(w);
    if (onPickPoint) return onPickPoint({ x: round2(w.x), y: round2(w.y) });
    const t = e.target as Element;
    const mk = t.closest('[data-marker]')?.getAttribute('data-marker');
    if (mk && onMarkerClick) return onMarkerClick(Number(mk));
    if (markerSel != null && (t.closest('[data-vid]') || t.closest('[data-wp]'))) onMarkerBlur?.();
    const vid = t.closest('[data-vid]')?.getAttribute('data-vid');
    if (vid) return togglePop({ kind: 'veh', id: vid, x: e.clientX, y: e.clientY });
    const wn = t.closest('[data-wp]')?.getAttribute('data-wp');
    if (wn) return onWpClick ? onWpClick(wn) : togglePop({ kind: 'wp', id: wn, x: e.clientX, y: e.clientY });
    closePop();
    if (markerSel != null) blankDown.current = { px: e.clientX, py: e.clientY };
    // 何もない所を押したら、ドラッグで地図を動かす（拡大しているときだけ）
    if (zoomed) {
      pan.current = { px: e.clientX, py: e.clientY, v: view, scale: ref.current!.getScreenCTM()!.a };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    }
  };
  const onMove = (e: PointerEvent) => {
    const p = pan.current;
    if (p) {
      const dx = (e.clientX - p.px) / p.scale;
      const dy = (e.clientY - p.py) / p.scale;
      setView(clampView(FULL, { ...p.v, x: p.v.x - dx, y: p.v.y - dy }));
      return;
    }
    if (mm) setMapCursor(toWorld(e));
    else if (onPickPoint) {
      const w = toWorld(e);
      setHover({ x: round2(w.x), y: round2(w.y) });
    }
  };
  const onUp = (e: PointerEvent) => {
    pan.current = null;
    const b = blankDown.current;
    blankDown.current = null;
    if (b && Math.hypot(e.clientX - b.px, e.clientY - b.py) < 5) onMarkerBlur?.();
  };
  const ghost = onPickPoint && markerDraft && hover ? hover : null;
  const wpGhost = onPickPoint && waypointDraft && hover ? hover : null;

  // 別の地図にいる車両は描かない（座標の意味が違うため）。地図が分からない車両は描く
  const onMap = s.vehicles.filter((v) => !v.mapId || v.mapId === map.id);
  const vehicles = [...onMap].sort((a) => (a.id === selected ? 1 : -1));
  // 重なった車両は、名前を上へ積んで、下の車両も見えるようにする（印 1 つ分＝0.8m × 文字の大きさ より近いとき）
  const rows = labelRows(vehicles, 0.8 * K);
  const snap = mm?.type === 'goto' && mm.cursor ? nearestWp(mm.cursor) : undefined;

  return (
    <div className="absolute inset-0">
      <svg
        ref={ref}
        data-pop-trigger
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        className={cx('h-full w-full touch-none select-none', mm || onPickPoint ? 'cursor-crosshair' : zoomed && 'cursor-grab')}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          pan.current = null;
          blankDown.current = null;
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <marker id={`arr-${mapKey}`} viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="#f59e0b" />
          </marker>
        </defs>

        {/* 床・方眼 */}
        <rect x={0} y={0} width={W} height={H} className="fill-slate-50 dark:fill-slate-950" />
        {/* ROS の地図（壁・棚 = 濃い色、未知 = 薄い色） */}
        {MAP_IMAGE && <image href={MAP_IMAGE} x={0} y={0} width={W} height={H} preserveAspectRatio="none" style={{ imageRendering: 'pixelated' }} className="dark:invert-[0.15]" />}
        {s.view.grid && (
          <g className="stroke-slate-200 dark:stroke-slate-800" strokeWidth={1.5 * K}>
            {GRID_X.map((k) => (
              <line key={'v' + k} x1={X(k)} y1={0} x2={X(k)} y2={H} />
            ))}
            {GRID_Y.map((k) => (
              <line key={'h' + k} x1={0} y1={Y(k)} x2={W} y2={Y(k)} />
            ))}
          </g>
        )}
        <rect x={0} y={0} width={W} height={H} fill="none" className="stroke-slate-400 dark:stroke-slate-600" strokeWidth={4 * K} />

        {/* 地点 */}
        {WAYPOINTS.map((w) => {
          const sel = wpSel === w.name || snap?.name === w.name;
          return (
            <g key={w.name} data-wp={w.name} className={cx(!mm && 'cursor-pointer')} opacity={waypointDraft?.editingName === w.name ? 0.3 : 1}>
              {sel && <circle cx={X(w.x)} cy={Y(w.y)} r={36 * K} className="fill-blue-500/15 stroke-blue-500" strokeWidth={4 * K} />}
              <circle cx={X(w.x)} cy={Y(w.y)} r={15 * K} className={cx('stroke-slate-500 dark:stroke-slate-400', w.charger ? 'fill-cyan-100' : 'fill-white dark:fill-slate-900')} strokeWidth={4 * K} />
              {(s.view.labels || mapKey === 'wp') && (
                <text x={X(w.x)} y={Y(w.y) + 46 * K} textAnchor="middle" fontSize={24 * K} fontWeight={600} className="fill-slate-500 dark:fill-slate-400">
                  {w.name}
                </text>
              )}
            </g>
          );
        })}

        {/* 置こうとしている地点（琥珀色）。置く場所を選んでいる間は、カーソルの位置にも薄く描く */}
        {waypointDraft && (
          <g pointerEvents="none" aria-label="置こうとしている地点">
            {wpGhost && <WaypointGlyph x={X(wpGhost.x)} y={Y(wpGhost.y)} k={K} tone="ghost" label="ここに置く" />}
            {waypointDraft.x !== undefined && waypointDraft.y !== undefined && (
              <>
                <circle cx={X(waypointDraft.x)} cy={Y(waypointDraft.y)} r={36 * K} fill="#f59e0b26" stroke="#f59e0b" strokeWidth={4 * K} strokeDasharray={`${10 * K} ${6 * K}`} />
                <WaypointGlyph
                  x={X(waypointDraft.x)}
                  y={Y(waypointDraft.y)}
                  k={K}
                  tone="draft"
                  thetaDeg={waypointDraft.thetaDeg ?? 0}
                  label={waypointDraft.name || waypointDraft.editingName || '新しい地点'}
                />
              </>
            )}
          </g>
        )}

        {/* マーカー（登録してあるもの。直している途中のものは、元の位置を薄く描く） */}
        {markers?.map((m) => {
          const sel = markerSel === m.id && !markerDraft;
          return (
            <g key={`mk-${m.id}`} data-marker={m.id} className={cx(onMarkerClick && !onPickPoint && 'cursor-pointer')} aria-label={`マーカー ${m.id}`} opacity={markerDraft?.editingId === m.id ? 0.3 : 1}>
              {sel && <circle cx={X(m.x)} cy={Y(m.y)} r={34 * K} className="fill-violet-500/15 stroke-violet-500" strokeWidth={4 * K} />}
              <MarkerGlyph x={X(m.x)} y={Y(m.y)} mount={m.mount} yawDeg={m.yawDeg} k={K} tone="set" label={`M${m.id}`} showYaw={sel} />
            </g>
          );
        })}

        {/* 置こうとしているマーカー（琥珀色）。置く場所を選んでいる間は、カーソルの位置にも薄く描く */}
        {markerDraft && (
          <g pointerEvents="none" aria-label="置こうとしているマーカー">
            {ghost && <MarkerGlyph x={X(ghost.x)} y={Y(ghost.y)} mount={markerDraft.mount} yawDeg={markerDraft.yawDeg} k={K} tone="ghost" label="ここに置く" />}
            {markerDraft.x !== undefined && markerDraft.y !== undefined && (
              <>
                <circle cx={X(markerDraft.x)} cy={Y(markerDraft.y)} r={34 * K} fill="#f59e0b26" stroke="#f59e0b" strokeWidth={4 * K} strokeDasharray={`${10 * K} ${6 * K}`} />
                <MarkerGlyph x={X(markerDraft.x)} y={Y(markerDraft.y)} mount={markerDraft.mount} yawDeg={markerDraft.yawDeg} k={K} tone="draft" label={markerDraft.editingId === undefined ? '新しいマーカー' : `M${markerDraft.editingId}`} showYaw />
              </>
            )}
          </g>
        )}

        {/* 予定の経路 */}
        {s.view.path &&
          mapKey !== 'wp' &&
          onMap
            .filter((v) => v.online && v.route.length > 1 && (!focusId || v.id === focusId))
            .map((v) => {
              const end = v.route[v.route.length - 1];
              return (
                <g key={'p' + v.id} opacity={v.paused || v.status === 'ERROR' ? 0.45 : 1}>
                  <polyline points={v.route.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ')} fill="none" stroke={COL.RUNNING} strokeOpacity={0.55} strokeWidth={7 * K} strokeDasharray={`${16 * K} ${12 * K}`} strokeLinecap="round" />
                  <circle cx={X(end.x)} cy={Y(end.y)} r={22 * K} fill="none" stroke={COL.RUNNING} strokeWidth={5 * K} />
                  <circle cx={X(end.x)} cy={Y(end.y)} r={8 * K} fill={COL.RUNNING} />
                </g>
              );
            })}

        {/* 車両 */}
        {vehicles.map((v) => {
          const col = v.paused && v.status === 'RUNNING' ? PAUSED_COL : COL[v.status];
          const dim = (focusId && v.id !== focusId) || mapKey === 'wp';
          const deg = (-v.theta * 180) / Math.PI;
          return (
            <g key={v.id} data-vid={v.id} transform={`translate(${X(v.x)} ${Y(v.y)}) scale(${K})`} opacity={dim ? 0.35 : 1} className={cx(!mm && 'cursor-pointer')}>
              {v.status === 'ERROR' && <circle r={30} fill="none" stroke="#dc2626" strokeWidth={6} className="pulse-ring" />}
              {v.id === selected && <circle r={44} fill="none" stroke="#2563eb" strokeWidth={5} strokeDasharray="8 6" />}
              <g transform={`rotate(${deg})`}>
  <circle r={38} fill="transparent" />
  <g transform="scale(0.8)">
    <AgvIcon color={col} />
  </g>
</g>
              <text y={-50 - 34 * (rows.get(v.id) ?? 0)} textAnchor="middle" fontSize={28} fontWeight={800} fill={col} stroke="white" strokeWidth={6} paintOrder="stroke">
                {v.name}
                {v.paused && v.status === 'RUNNING' ? ' ⏸' : ''}
              </text>
            </g>
          );
        })}

        {/* 地図の操作モード */}
        {mm?.cursor && mm.type === 'goto' && !snap && (
          <g pointerEvents="none">
            <circle cx={X(mm.cursor.x)} cy={Y(mm.cursor.y)} r={20 * K} fill="none" stroke="#f59e0b" strokeWidth={5 * K} />
            <circle cx={X(mm.cursor.x)} cy={Y(mm.cursor.y)} r={5 * K} fill="#f59e0b" />
          </g>
        )}
        {mm?.type === 'pose' && mm.p && (
          <g pointerEvents="none">
            <circle cx={X(mm.p.x)} cy={Y(mm.p.y)} r={22 * K} fill="#f59e0b33" stroke="#f59e0b" strokeWidth={5 * K} />
            {mm.cursor && <line x1={X(mm.p.x)} y1={Y(mm.p.y)} x2={X(mm.cursor.x)} y2={Y(mm.cursor.y)} stroke="#f59e0b" strokeWidth={7 * K} markerEnd={`url(#arr-${mapKey})`} />}
          </g>
        )}
      </svg>
      <div className="absolute right-2 bottom-2 z-10 flex flex-col overflow-hidden rounded-md border border-slate-300 bg-white text-sm shadow dark:border-slate-600 dark:bg-slate-800">
        <button type="button" title="拡大" className="h-8 w-8 hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-slate-700" disabled={view.w <= FULL.w / MAX_ZOOM + 0.5} onClick={() => zoomBtn(STEP)}>
          ＋
        </button>
        <button type="button" title="縮小" className="h-8 w-8 border-t border-slate-200 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-700" disabled={!zoomed} onClick={() => zoomBtn(1 / STEP)}>
          －
        </button>
        <button type="button" title="全体を表示" className="h-8 w-8 border-t border-slate-200 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-700" disabled={!zoomed} onClick={() => setView(FULL)}>
          ⤢
        </button>
      </div>
      {mm && <MapModeBar />}
    </div>
  );
}

function MapModeBar() {
  const s = useStore();
  const mm = s.mapMode!;
  const v = veh(mm.vid);
  if (!v) return null;
  return (
    <div className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-slate-900 px-4 py-2.5 text-sm text-white shadow-xl">
      <span className="rounded bg-amber-500 px-1.5 py-0.5 text-xs font-bold text-slate-900">{mm.type === 'goto' ? '移動先の指定' : '現在地の設定'}</span>
      {mm.type === 'goto' ? (
        <>
          <span>
            <b>{v.name}</b> の移動先を地図でクリック
          </span>
          <span className="text-slate-400">または</span>
          <select
            className="rounded bg-slate-700 px-2 py-1 text-white"
            value=""
            onChange={(e) => {
              const w = wpByName(e.target.value);
              if (w) askGoto(v.id, w);
            }}
          >
            <option value="">一覧から選ぶ…</option>
            {WAYPOINTS.map((w) => (
              <option key={w.name} value={w.name}>
                {w.name}（{w.label}）
              </option>
            ))}
          </select>
        </>
      ) : (
        <span>
          <b>{v.name}</b> {mm.p ? '② 車両が向いている方向をクリック' : '① 車両が今いる場所をクリック'}
        </span>
      )}
      <button type="button" className="rounded border border-slate-600 px-2 py-1 hover:bg-slate-700" onClick={cancelMapMode}>
        キャンセル（Esc）
      </button>
    </div>
  );
}
