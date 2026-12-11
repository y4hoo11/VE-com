// 地図・地点の画面の「地点」の欄（spec/map/waypoint-editing.feature）。
// だれでも一覧を見られる。管理者だけが、足す・動かす・名前と別名と充電の印を変える・消す（MAP-043〜046・051）。消す前に確かめを求める（MAP-045・059）。
// 地点が無い地図では、見る人の役割で文を変えて示す（MAP-041）。車両がまだ地点の一覧を受け取れないことを、直す管理者に示す（MAP-102）。
// 地図を押すと置く場所が埋まる。足している・直している間は、置く姿を地図に描く（onDraft で MapPage に渡し、MapView が描く。MarkerPanel と同じ形）。値の決まり（名前・別名の重なり、通れる場所か、タスクが使っているか）は運行管理システムが確かめ、断る文をそのまま出す
import { useEffect, useState } from 'react';
import type { Pt } from '../../shared/store/data';
import { isAdmin, toast, useStore } from '../../shared/store/store';
import { Btn, Card, Kv, inputCls, Tag } from '../../shared/ui/ui';
import { cx } from '../../shared/ui/uiUtils';
import { addWaypoint, noWaypointsText, removeWaypoint, updateWaypoint, VEHICLE_NOT_READY_TEXT, waypointError, type WaypointBook, type WaypointDraft, type WaypointItem } from './waypoints';

type Form = { name: string; aliases: string; x: string; y: string; thetaDeg: string; charger: boolean };

const toForm = (w: WaypointItem): Form => ({ name: w.name, aliases: w.aliases.join('、'), x: String(w.x), y: String(w.y), thetaDeg: String(w.thetaDeg), charger: w.charger });
const EMPTY: Form = { name: '', aliases: '', x: '', y: '', thetaDeg: '', charger: false };
// 空の欄は「決めていない」として送る（向きは 0 度になる。位置は運行管理システムが断る）
const num = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v));
// 地図に描ける数か（空や数でない欄は描かない）
const finite = (v: string): number | undefined => {
  const n = num(v);
  return n !== undefined && Number.isFinite(n) ? n : undefined;
};
const fromForm = (f: Form): Partial<WaypointItem> => ({
  name: f.name,
  aliases: f.aliases.split(/[、,]/).map((a) => a.trim()).filter((a) => a !== ''),
  x: num(f.x),
  y: num(f.y),
  thetaDeg: num(f.thetaDeg),
  charger: f.charger,
});

const OPEN = ['PENDING', 'ASSIGNED', 'IN_PROGRESS'];

export function WaypointPanel(props: {
  mapId: string;
  book: WaypointBook | null;
  error: string;
  onSaved: (book: WaypointBook) => void;
  sel: string | null;
  setSel: (name: string | null) => void;
  /** 地図を押して選んだ位置（足している・直している間だけ、地図が位置を返す） */
  picked: Pt | null;
  /** 足している・直している途中の地点（足している・直している間だけ。地図を押すと置く場所を選び、置く姿を描く）。やめたら null */
  onDraft: (draft: WaypointDraft | null) => void;
}) {
  const s = useStore();
  const { mapId, book, sel, setSel, picked, onDraft } = props;
  const admin = isAdmin();
  const [mode, setMode] = useState<'view' | 'add' | 'edit'>('view');
  const [form, setForm] = useState<Form>(EMPTY);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState<{ error: string; tasks: { id: string; title: string }[] } | null>(null);
  const selected = book?.waypoints.find((w) => w.name === sel) ?? null;

  // 地図で選んだ位置を欄に入れ、地図を替えたら編集をやめる（MarkerPanel と同じ形）
  const [seen, setSeen] = useState({ picked, mapId, sel });
  if (seen.picked !== picked || seen.mapId !== mapId || seen.sel !== sel) {
    setSeen({ picked, mapId, sel });
    if (seen.sel !== sel) setConfirming(false);
    if (picked && seen.picked !== picked && mode !== 'view') setForm((f) => ({ ...f, x: String(picked.x), y: String(picked.y) }));
    if (seen.mapId !== mapId) {
      setMode('view');
      setConfirming(false);
      setErr(null);
    }
  }

  const open = (m: 'add' | 'edit', f: Form) => {
    setForm(f);
    setMode(m);
    setErr(null);
    setConfirming(false);
  };
  const close = () => {
    setMode('view');
    setErr(null);
  };

  // 置く姿を地図に描くため、途中の地点を MapPage に知らせる（親の状態を合わせるだけなので effect にする）
  const editingName = mode === 'edit' ? (sel ?? undefined) : undefined;
  const draftX = finite(form.x);
  const draftY = finite(form.y);
  const draftTheta = finite(form.thetaDeg);
  useEffect(() => {
    onDraft(mode === 'view' ? null : { editingName, name: form.name.trim(), x: draftX, y: draftY, thetaDeg: draftTheta, charger: form.charger });
  }, [mode, editingName, form.name, draftX, draftY, draftTheta, form.charger, onDraft]);
  useEffect(() => () => onDraft(null), [onDraft]);
  const save = async () => {
    if (!book) return;
    try {
      const next = mode === 'add' ? await addWaypoint(mapId, book.revision, fromForm(form)) : await updateWaypoint(mapId, book.revision, sel!, fromForm(form));
      props.onSaved(next);
      const name = form.name.trim();
      toast(mode === 'add' ? `地点 ${name} を足しました` : `地点 ${name} を直しました`);
      setSel(name);
      close();
    } catch (e) {
      setErr(waypointError(e, '地点を直せませんでした'));
    }
  };
  const remove = async () => {
    if (!book || !selected) return;
    try {
      props.onSaved(await removeWaypoint(mapId, book.revision, selected.name));
      toast(`地点 ${selected.name} を消しました`);
      setSel(null);
      setErr(null);
    } catch (e) {
      setErr(waypointError(e, '地点を消せませんでした'));
    }
    setConfirming(false);
  };

  const set = (k: Exclude<keyof Form, 'charger'>) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const usedBy = (w: WaypointItem) => s.tasks.filter((t) => OPEN.includes(t.status) && [w.name, ...w.aliases].some((n) => n === t.start || n === t.target)).length;

  const errorBox = err && (
    <div role="alert" className="space-y-1 text-sm text-red-600">
      <p>{err.error}</p>
      {err.tasks.length > 0 && (
        <ul aria-label="この地点を使っているタスク" className="list-disc pl-5">
          {err.tasks.map((t) => (
            <li key={t.id}>{t.title}</li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <Card
      title={
        <>
          地点<span className="text-xs font-normal text-slate-500">{book ? `${book.waypoints.length}件` : ''}</span>
        </>
      }
      right={
        admin &&
        mode === 'view' && (
          <Btn
            size="sm"
            admin
            onClick={() => {
              setSel(null);
              open('add', EMPTY);
            }}
          >
            ＋ 追加
          </Btn>
        )
      }
      bodyClass="overflow-auto"
      className="min-h-0 flex-1"
    >
      {props.error && <p className="px-4 py-2.5 text-sm text-red-600">{props.error}</p>}

      {mode !== 'view' ? (
        <form
          className="space-y-3 p-4"
          aria-label={mode === 'add' ? '地点を足す' : '地点を直す'}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <p role="note" aria-label="車両への届き方" className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
            {VEHICLE_NOT_READY_TEXT}
          </p>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            名前
            <input aria-label="名前" className={cx(inputCls, 'mt-1 font-normal')} value={form.name} onChange={set('name')} />
          </label>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            別名<span className="ml-2 font-normal text-slate-500">「、」で区切る</span>
            <input aria-label="別名" className={cx(inputCls, 'mt-1 font-normal')} value={form.aliases} onChange={set('aliases')} />
          </label>
          <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
            置く場所
            <div className="mt-1 flex gap-2 font-normal">
              <input aria-label="x" placeholder="x [m]" className={inputCls} value={form.x} onChange={set('x')} inputMode="decimal" />
              <input aria-label="y" placeholder="y [m]" className={inputCls} value={form.y} onChange={set('y')} inputMode="decimal" />
            </div>
            <p role="status" aria-label="置く場所の選び方" className={cx('mt-1 font-normal', form.x === '' || form.y === '' ? 'font-bold text-amber-700 dark:text-amber-300' : 'text-slate-500')}>
              {form.x === '' || form.y === '' ? '地図を押して、置く場所を選んでください' : '地図を押しても、置き直せます'}
            </p>
          </div>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
            向き<span className="ml-2 font-normal text-slate-500">度（右が 0、上が 90。空なら 0）</span>
            <input aria-label="向き" className={cx(inputCls, 'mt-1 font-normal')} value={form.thetaDeg} onChange={set('thetaDeg')} inputMode="decimal" />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" aria-label="充電の印" checked={form.charger} onChange={(e) => setForm((f) => ({ ...f, charger: e.target.checked }))} />
            充電の印（充電する場所）
          </label>
          {errorBox}
          <div className="flex gap-2 pt-1">
            <Btn type="submit" variant="pri" admin>
              {mode === 'add' ? '足す' : '直す'}
            </Btn>
            <Btn type="button" onClick={close}>
              やめる
            </Btn>
          </div>
        </form>
      ) : (
        <>
          {selected && admin && (
            <div className="border-b border-slate-200 p-4 dark:border-slate-700">
              <p className="mb-2 text-sm font-bold">地点 {selected.name}</p>
              <Kv
                rows={[
                  ['置く場所', `x ${selected.x} m・y ${selected.y} m`],
                  ['向き', `${selected.thetaDeg} 度`],
                  ['別名', selected.aliases.join('、') || '—'],
                ]}
              />
              {confirming ? (
                <div role="alertdialog" aria-label="消す前の確かめ" className="mt-2 space-y-2">
                  <p className="text-sm">
                    {mapId} の地点 {selected.name} を消してよいですか？
                  </p>
                  <div className="flex gap-2">
                    <Btn variant="danger" admin onClick={() => void remove()}>
                      消す
                    </Btn>
                    <Btn onClick={() => setConfirming(false)}>やめる</Btn>
                  </div>
                </div>
              ) : (
                <div className="mt-2 flex gap-2">
                  <Btn size="sm" admin onClick={() => open('edit', toForm(selected))}>
                    直す
                  </Btn>
                  <Btn size="sm" admin onClick={() => setConfirming(true)}>
                    消す
                  </Btn>
                </div>
              )}
              <div className="mt-2">{errorBox}</div>
            </div>
          )}
          {book?.waypoints.length === 0 && (
            <p role="status" aria-label="地点が無い" className="px-4 py-2.5 text-sm text-slate-500">
              {noWaypointsText(admin)}
            </p>
          )}
          <div aria-label="地点の一覧">
            {book?.waypoints.map((w) => (
              <button
                type="button"
                key={w.name}
                onClick={() => {
                  setSel(sel === w.name ? null : w.name);
                  setConfirming(false);
                  setErr(null);
                }}
                className={cx('block w-full border-b border-slate-100 px-4 py-2.5 text-left hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800', sel === w.name && 'bg-blue-50 dark:bg-blue-950')}
              >
                <div className="flex items-center gap-2">
                  <b>{w.name}</b>
                  {w.charger && <Tag tone="blue">充電器</Tag>}
                  <span className="ml-auto text-xs text-slate-500">
                    ({w.x}, {w.y})・{w.thetaDeg} 度
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  別名: {w.aliases.join('、') || '—'} ・ 未完了のタスク {usedBy(w)}件
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
