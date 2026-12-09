// 地図・地点の画面の「マーカー」の欄（spec/map/marker-editing.feature）。
// だれでも一覧を見られる（MAP-072）。管理者だけが、足す・直す・消す（MAP-062〜066・071）。消す前に確かめを求める（MAP-065・067）。
// 位置は、地図を押して選ぶか、数で入れる。値の決まり（番号・地図の中・壁から 0.3 m・高さ・向き）は運行管理システムが確かめ、断る文をそのまま出す
import { useState } from 'react';
import type { Pt } from '../../shared/store/data';
import { isAdmin, toast } from '../../shared/store/store';
import { Btn, Card, Field, inputCls } from '../../shared/ui/ui';
import { cx } from '../../shared/ui/uiUtils';
import { addMarker, markerError, MOUNT_TEXT, removeMarker, updateMarker, type MarkerBook, type MarkerItem, type MarkerMount } from './markers';

type Form = { id: string; mount: MarkerMount; x: string; y: string; heightM: string; yawDeg: string };

const toForm = (m: MarkerItem): Form => ({ id: String(m.id), mount: m.mount, x: String(m.x), y: String(m.y), heightM: m.heightM == null ? '' : String(m.heightM), yawDeg: String(m.yawDeg) });
const EMPTY: Form = { id: '', mount: 'wall', x: '', y: '', heightM: '0.15', yawDeg: '' };
// 空の欄は「決めていない」として送る（運行管理システムが断る）
const num = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v));
const fromForm = (f: Form) => ({ id: num(f.id), mount: f.mount, x: num(f.x), y: num(f.y), heightM: f.mount === 'wall' ? num(f.heightM) : null, yawDeg: num(f.yawDeg) }) as MarkerItem;

export function MarkerPanel(props: {
  mapId: string;
  book: MarkerBook | null;
  error: string;
  onSaved: (book: MarkerBook) => void;
  sel: number | null;
  setSel: (id: number | null) => void;
  /** 地図を押して選んだ位置（選んでいる間だけ地図が位置を返す） */
  picked: Pt | null;
  picking: boolean;
  setPicking: (on: boolean) => void;
}) {
  const { mapId, book, sel, setSel, picked, picking, setPicking } = props;
  const admin = isAdmin();
  const [mode, setMode] = useState<'view' | 'add' | 'edit'>('view');
  const [form, setForm] = useState<Form>(EMPTY);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  const selected = book?.markers.find((m) => m.id === sel) ?? null;

  // 地図で選んだ位置を欄に入れ、地図を替えたら編集をやめる。
  // effect ではなく、描くときに前の値と比べて合わせる（React の「props が変わったら状態を合わせる」の形。MapView と同じ）
  const [seen, setSeen] = useState({ picked, mapId });
  if (seen.picked !== picked || seen.mapId !== mapId) {
    setSeen({ picked, mapId });
    if (picked && seen.picked !== picked) setForm((f) => ({ ...f, x: String(picked.x), y: String(picked.y) }));
    if (seen.mapId !== mapId) {
      setMode('view');
      setConfirming(false);
      setErr('');
    }
  }

  const close = () => {
    setMode('view');
    setPicking(false);
    setErr('');
  };
  const save = async () => {
    if (!book) return;
    try {
      const next = mode === 'add' ? await addMarker(mapId, book.revision, fromForm(form)) : await updateMarker(mapId, book.revision, { ...fromForm(form), id: Number(form.id) });
      props.onSaved(next);
      toast(mode === 'add' ? `マーカー ${form.id} を足しました` : `マーカー ${form.id} を直しました`);
      setSel(Number(form.id));
      close();
    } catch (e) {
      setErr(markerError(e, 'マーカーの位置を直せませんでした'));
    }
  };
  const remove = async () => {
    if (!book || !selected) return;
    try {
      props.onSaved(await removeMarker(mapId, book.revision, selected.id));
      toast(`マーカー ${selected.id} を消しました`);
      setSel(null);
    } catch (e) {
      toast(markerError(e, 'マーカーの位置を消せませんでした'), 'warn');
    }
    setConfirming(false);
  };

  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Card
      title={
        <>
          マーカー<span className="text-xs font-normal text-slate-500">{book ? `${book.markers.length}件` : ''}</span>
        </>
      }
      right={
        admin &&
        mode === 'view' && (
          <Btn
            size="sm"
            admin
            onClick={() => {
              setForm(EMPTY);
              setMode('add');
              setConfirming(false);
            }}
          >
            ＋ 追加
          </Btn>
        )
      }
      bodyClass="overflow-auto"
    >
      {props.error && <p className="px-4 py-2.5 text-sm text-red-600">{props.error}</p>}

      {mode !== 'view' ? (
        <form
          className="space-y-2 p-4"
          aria-label={mode === 'add' ? 'マーカーを足す' : 'マーカーを直す'}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="番号（0〜49）">
            <input aria-label="番号" className={inputCls} value={form.id} onChange={set('id')} disabled={mode === 'edit'} inputMode="numeric" />
          </Field>
          <Field label="貼り方">
            <select aria-label="貼り方" className={inputCls} value={form.mount} onChange={set('mount')}>
              <option value="wall">壁</option>
              <option value="floor">床</option>
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="x [m]">
              <input aria-label="x" className={inputCls} value={form.x} onChange={set('x')} />
            </Field>
            <Field label="y [m]">
              <input aria-label="y" className={inputCls} value={form.y} onChange={set('y')} />
            </Field>
          </div>
          <Btn type="button" size="sm" onClick={() => setPicking(!picking)} className={cx(picking && 'ring-2 ring-violet-500')}>
            {picking ? '地図を押して位置を選んでください' : '地図で位置を選ぶ'}
          </Btn>
          {form.mount === 'wall' && (
            <Field label="高さ（床からマーカーの中心まで）[m]">
              <input aria-label="高さ" className={inputCls} value={form.heightM} onChange={set('heightM')} />
            </Field>
          )}
          <Field label={form.mount === 'wall' ? '向き（表が向いている向き）[度]' : '向き（上辺が向いている向き）[度]'} hint="右が 0、上が 90、左が 180（-180〜180）">
            <input aria-label="向き" className={inputCls} value={form.yawDeg} onChange={set('yawDeg')} />
          </Field>
          {err && (
            <p role="alert" className="text-sm text-red-600">
              {err}
            </p>
          )}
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
          {selected && (
            <div className="border-b border-slate-200 p-4 dark:border-slate-700">
              <p className="text-sm">
                <b>マーカー {selected.id}</b>（{MOUNT_TEXT[selected.mount]}）({selected.x}, {selected.y})
                {selected.heightM != null && `・高さ ${selected.heightM} m`}・向き {selected.yawDeg} 度
              </p>
              {admin &&
                (confirming ? (
                  <div role="alertdialog" aria-label="消す前の確かめ" className="mt-2 space-y-2">
                    <p className="text-sm">
                      {mapId} のマーカー {selected.id} の位置を消してよいですか？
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
                    <Btn
                      size="sm"
                      admin
                      onClick={() => {
                        setForm(toForm(selected));
                        setMode('edit');
                      }}
                    >
                      直す
                    </Btn>
                    <Btn size="sm" admin onClick={() => setConfirming(true)}>
                      消す
                    </Btn>
                  </div>
                ))}
            </div>
          )}
          {book?.markers.length === 0 && <p className="px-4 py-2.5 text-sm text-slate-500">この地図にはマーカーがありません</p>}
          {book?.markers.map((m) => (
            <button
              type="button"
              key={m.id}
              onClick={() => {
                setSel(sel === m.id ? null : m.id);
                setConfirming(false);
              }}
              className={cx('block w-full border-b border-slate-100 px-4 py-2 text-left hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800', sel === m.id && 'bg-violet-50 dark:bg-violet-950')}
            >
              <b>M{m.id}</b> <span className="text-sm text-slate-500">{MOUNT_TEXT[m.mount]}</span>
              <span className="ml-2 text-xs text-slate-500">
                ({m.x}, {m.y}) 向き {m.yawDeg} 度
              </span>
            </button>
          ))}
        </>
      )}
    </Card>
  );
}
