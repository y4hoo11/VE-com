// マーカーの模様を描く（MAP-091）。模様は domain の表から描く（車両が読む模様と同じ。MAP-092）。
// 上辺の側に「上」を添え、まわりに1マス分の白いフチを空ける（印刷用のファイルと同じ見た目）
import { MARKER_CELLS, markerPatternCells } from '@ve-con/domain';

export function MarkerPattern({ id, size = 132 }: { id: number; size?: number }) {
  const cells = markerPatternCells(id);
  const n = MARKER_CELLS + 2; // 白いフチを含めたマスの数
  return (
    <figure className="inline-flex flex-col items-center gap-0.5">
      <figcaption className="text-[11px] leading-none text-slate-500">▲ 上</figcaption>
      <svg role="img" aria-label={`番号 ${id} のマーカーの模様`} width={size} height={size} viewBox={`0 0 ${n} ${n}`} className="rounded border border-slate-300 bg-white dark:border-slate-600" shapeRendering="crispEdges">
        <rect x={1} y={1} width={MARKER_CELLS} height={MARKER_CELLS} fill="#000" />
        {cells.flatMap((row, r) => row.map((white, c) => (white ? <rect key={`${r}-${c}`} x={1 + c} y={1 + r} width={1} height={1} fill="#fff" /> : null)))}
      </svg>
    </figure>
  );
}
