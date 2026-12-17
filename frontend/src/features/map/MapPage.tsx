// 地図・地点：地図と地点の確認。地点は、だれでも見られ、管理者が足し・直し・消せる（spec/map/waypoint-editing.feature。WaypointPanel）
// マーカーの位置は、だれでも見られ、管理者が足し・直し・消せる（spec/map/marker-editing.feature。MarkerPanel）
import { useState } from 'react';
import type { Pt } from '../../shared/store/data';
import { MarkerPanel } from './MarkerPanel';
import { useMarkers, type MarkerDraft } from './markers';
import { MAP, MAP_IDS } from '../../shared/store/map';
import { pickMap, useStore } from '../../shared/store/store';
import { MapView } from './MapView';
import { Card, inputCls, Kv } from '../../shared/ui/ui';
import { WaypointPanel } from './WaypointPanel';
import { useWaypointBook, type WaypointDraft } from './waypoints';
import { cx } from '../../shared/ui/uiUtils';

export function MapPage() {
  const s = useStore();
  const [sel, setSel] = useState<string | null>(null);
  const [markerSel, setMarkerSel] = useState<number | null>(null);
  // 足している・直している途中のマーカー（MarkerPanel が知らせる）。ある間は、地図を押すと置く場所を選ぶ
  const [draft, setDraft] = useState<MarkerDraft | null>(null);
  const [picked, setPicked] = useState<Pt | null>(null);
  const markers = useMarkers(MAP.id);
  const waypoints = useWaypointBook(MAP.id);
  // 足している・直している途中の地点（WaypointPanel が知らせる）。ある間は、地図を押すと置く場所を選び、置く姿を描く
  const [wpDraft, setWpDraft] = useState<WaypointDraft | null>(null);
  return (
    <div className="grid h-full grid-cols-[1fr_380px] gap-3 p-3">
      <Card
        title={
          <>
            地図
            <select
              aria-label="表示する地図"
              className={cx(inputCls, 'w-64! font-normal')}
              value={MAP.id}
              onChange={(e) => {
                setSel(null);
                setMarkerSel(null);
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
          onMarkerBlur={() => setMarkerSel(null)}
          onPickPoint={draft || wpDraft ? setPicked : undefined}
          markerDraft={draft}
          waypointDraft={wpDraft}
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
        <WaypointPanel
          mapId={MAP.id}
          book={waypoints.book}
          error={waypoints.error}
          onSaved={waypoints.setBook}
          sel={sel}
          setSel={setSel}
          picked={picked}
          onDraft={setWpDraft}
        />
        <MarkerPanel
          mapId={MAP.id}
          book={markers.book}
          error={markers.error}
          onSaved={markers.setBook}
          sel={markerSel}
          setSel={setMarkerSel}
          picked={picked}
          onDraft={setDraft}
        />
      </div>
    </div>
  );
}
