// 地図・地点：地図と地点（config/waypoints/<地図名>.yaml、無ければ waypoints.yaml）の確認。地点の編集は将来。
// マーカーの位置は、だれでも見られ、管理者が足し・直し・消せる（spec/map/marker-editing.feature。MarkerPanel）
import { useState } from 'react';
import type { Pt } from '../../shared/store/data';
import { MarkerPanel } from './MarkerPanel';
import { useMarkers } from './markers';
import { WAYPOINTS } from '../../shared/store/data';
import { activeOwnWaypoints, MAP, MAP_IDS } from '../../shared/store/map';
import { pickMap, useStore } from '../../shared/store/store';
import { MapView } from './MapView';
import { Btn, Card, inputCls, Kv, Tag } from '../../shared/ui/ui';
import { cx } from '../../shared/ui/uiUtils';

export function MapPage() {
  const s = useStore();
  const [sel, setSel] = useState<string | null>(null);
  const [markerSel, setMarkerSel] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Pt | null>(null);
  const markers = useMarkers(MAP.id);
  return (
    <div className="grid h-full grid-cols-[1fr_380px] gap-3 p-3">
      <Card
        title={
          <>
            地図
            <select
              aria-label="表示する地図"
              className={cx(inputCls, 'w-64 font-normal')}
              value={MAP.id}
              onChange={(e) => {
                setSel(null);
                setMarkerSel(null);
                setPicking(false);
                pickMap(e.target.value);
              }}
            >
              {MAP_IDS.map((id) => {
                const n = s.vehicles.filter((v) => v.mapId === id).length;
                return (
                  <option key={id} value={id}>
                    {id}
                    {n ? `（車両 ${n}台）` : ''}
                  </option>
                );
              })}
            </select>
          </>
        }
        bodyClass="relative"
      >
        <MapView
          mapKey="wp"
          wpSel={sel}
          onWpClick={(n) => setSel(sel === n ? null : n)}
          markers={markers.book?.markers}
          markerSel={markerSel}
          onMarkerClick={(id) => setMarkerSel(markerSel === id ? null : id)}
          onPickPoint={
            picking
              ? (p) => {
                  setPicked(p);
                  setPicking(false);
                }
              : undefined
          }
        />
      </Card>
      <div className="flex min-h-0 flex-col gap-3">
        <Card title="地図の情報" bodyClass="p-4">
          <Kv
            rows={[
              ['大きさ', `${MAP.width.toFixed(1)}m × ${MAP.height.toFixed(1)}m`],
            ]}
          />
        </Card>
        <Card
          title={
            <>
              地点<span className="text-xs font-normal text-slate-500">{WAYPOINTS.length}件</span>
              {!activeOwnWaypoints() && (
                <span title="この地図用の地点ファイルが無いので、共通の waypoints.yaml を表示しています">
                  <Tag tone="amber">共通の地点</Tag>
                </span>
              )}
            </>
          }
          right={
            <Btn size="sm" admin disabled title="未対応">
              ＋ 追加
            </Btn>
          }
          bodyClass="overflow-auto"
          className="min-h-0 flex-1"
        >
          {WAYPOINTS.map((w) => {
            const n = s.tasks.filter((t) => (t.start === w.name || t.target === w.name) && ['PENDING', 'ASSIGNED', 'IN_PROGRESS'].includes(t.status)).length;
            return (
              <button
                type="button"
                key={w.name}
                onClick={() => setSel(sel === w.name ? null : w.name)}
                className={cx('block w-full border-b border-slate-100 px-4 py-2.5 text-left hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800', sel === w.name && 'bg-blue-50 dark:bg-blue-950')}
              >
                <div className="flex items-center gap-2">
                  <b>{w.name}</b>
                  <span className="text-sm text-slate-500">{w.label}</span>
                  {w.charger && <Tag tone="blue">充電器</Tag>}
                  <span className="ml-auto text-xs text-slate-500">
                    ({w.x}, {w.y})
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  別名: {w.aliases.join('、') || '—'} ・ 未完了のタスク {n}件
                </div>
              </button>
            );
          })}
        </Card>
        <MarkerPanel
          mapId={MAP.id}
          book={markers.book}
          error={markers.error}
          onSaved={markers.setBook}
          sel={markerSel}
          setSel={setMarkerSel}
          picked={picked}
          picking={picking}
          setPicking={setPicking}
        />
      </div>
    </div>
  );
}
