// 地図・地点の画面の「マーカー」の欄（spec/map/marker-editing.feature）。
// だれでも一覧を見られる（MAP-072）。管理者だけが、足す・直す・消す（MAP-062〜066・071）。消す前に確かめを求める（MAP-065・067）。
// 置く場所は地図を押して選び、向きは向きのボタンとつまみで決める。数で入れるのは、細かく決めたいときだけ（「数値で細かく入れる」の中）。
// 足している・直している間は、置く姿を地図に描く（onDraft で MapPage に渡し、MapView が描く）。
// 選んだマーカーの模様を、だれにでも見せる（MAP-091）。管理者は、1つ、または地図ごとにまとめて発行できる（MAP-093・094・098。発行させないのは端末の側だけ）
// 値の決まり（番号・地図の中・壁から 0.3 m・高さ・向き）は運行管理システムが確かめ、断る文をそのまま出す
// 高さは、人には黒い四角の下辺の高さで入れさせ、見せる。運行管理システムとは中心の高さでやりとりする（2026-12-10 に決めた）
import { MARKER_BOTTOM_DEFAULT_M, markerBottomHeightM, markerCenterHeightM } from '@ve-con/domain';
import { useEffect, useState } from 'react';
import type { Pt } from '../../shared/store/data';
import { isAdmin, toast } from '../../shared/store/store';
import { Btn, Card, Field, inputCls } from '../../shared/ui/ui';
import { cx } from '../../shared/ui/uiUtils';
import { MarkerPattern } from './MarkerPattern';
import { downloadMarkerSheets } from './markerSheetDownload';
import { addMarker, markerError, MOUNT_TEXT, nextMarkerId, removeMarker, updateMarker, type MarkerBook, type MarkerDraft, type MarkerItem, type MarkerMount } from './markers';

/** bottomM は下辺の高さ [m] */
type Form = { id: string; mount: MarkerMount; x: string; y: string; bottomM: string; yawDeg: string };

const toForm = (m: MarkerItem): Form => ({ id: String(m.id), mount: m.mount, x: String(m.x), y: String(m.y), bottomM: m.heightM == null ? '' : String(markerBottomHeightM(m.heightM)), yawDeg: String(m.yawDeg) });
const emptyForm = (book: MarkerBook | null): Form => ({ id: String(nextMarkerId(book?.markers ?? []) ?? ''), mount: 'wall', x: '', y: '', bottomM: String(MARKER_BOTTOM_DEFAULT_M), yawDeg: '' });
// 空の欄は「決めていない」として送る（運行管理システムが断る）
const num = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v));
// 数でないものは、そのまま運行管理システムに送って断らせる
const centerOf = (v: string) => {
  const n = num(v);
  return n === undefined || !Number.isFinite(n) ? n : markerCenterHeightM(n);
};
const fromForm = (f: Form) => ({ id: num(f.id), mount: f.mount, x: num(f.x), y: num(f.y), heightM: f.mount === 'wall' ? centerOf(f.bottomM) : null, yawDeg: num(f.yawDeg) }) as MarkerItem;
const finite = (v: string) => {
  const n = num(v);
  return n !== undefined && Number.isFinite(n) ? n : undefined;
};

/** 向きのボタン（右が 0、上が 90、左が 180、下が -90） */
const DIRECTIONS = [
  { deg: 0, label: '右', arrow: '→' },
  { deg: 90, label: '上', arrow: '↑' },
  { deg: 180, label: '左', arrow: '←' },
  { deg: -90, label: '下', arrow: '↓' },
] as const;

export function MarkerPanel(props: {
  mapId: string;
  book: MarkerBook | null;
  error: string;
  onSaved: (book: MarkerBook) => void;
  sel: number | null;
  setSel: (id: number | null) => void;
  /** 地図を押して選んだ位置（足している・直している間だけ、地図が位置を返す） */
  picked: Pt | null;
  /** 足している・直している途中のマーカーを知らせる（地図に置く姿を描くため）。やめたら null */
  onDraft: (draft: MarkerDraft | null) => void;
}) {
  const { mapId, book, sel, setSel, picked, onDraft } = props;
  const admin = isAdmin();
  const [mode, setMode] = useState<'view' | 'add' | 'edit'>('view');
  const [form, setForm] = useState<Form>(() => emptyForm(book));
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  /** 足したばかりのマーカーの番号（続けて発行できることを示す。MAP-096） */
  const [added, setAdded] = useState<number | null>(null);
  const selected = book?.markers.find((m) => m.id === sel) ?? null;

  // 地図で選んだ位置を欄に入れ、地図を替えたら編集をやめる。
  // effect ではなく、描くときに前の値と比べて合わせる（React の「props が変わったら状態を合わせる」の形。MapView と同じ）
  const [seen, setSeen] = useState({ picked, mapId });
  if (seen.picked !== picked || seen.mapId !== mapId) {
    setSeen({ picked, mapId });
    if (picked && seen.picked !== picked && mode !== 'view') setForm((f) => ({ ...f, x: String(picked.x), y: String(picked.y) }));
    if (seen.mapId !== mapId) {
      setMode('view');
      setConfirming(false);
      setErr('');
    }
  }

  // 置く姿を地図に描くため、途中のマーカーを MapPage に知らせる（親の状態を合わせるだけなので effect にする）
  const editingId = mode === 'edit' ? Number(form.id) : undefined;
  const draftX = finite(form.x);
  const draftY = finite(form.y);
  const draftYaw = finite(form.yawDeg);
  useEffect(() => {
    onDraft(mode === 'view' ? null : { editingId, mount: form.mount, x: draftX, y: draftY, yawDeg: draftYaw });
  }, [mode, editingId, form.mount, draftX, draftY, draftYaw, onDraft]);
  useEffect(() => () => onDraft(null), [onDraft]);

  const close = () => {
    setMode('view');
    setErr('');
  };
  const save = async () => {
    if (!book) return;
    try {
      const next = mode === 'add' ? await addMarker(mapId, book.revision, fromForm(form)) : await updateMarker(mapId, book.revision, { ...fromForm(form), id: Number(form.id) });
      props.onSaved(next);
      toast(mode === 'add' ? `マーカー ${form.id} を足しました` : `マーカー ${form.id} を直しました`);
      setAdded(mode === 'add' ? Number(form.id) : null);
      setSel(Number(form.id));
      close();
    } catch (e) {
      setErr(markerError(e, 'マーカーの位置を直せませんでした'));
    }
  };
  const issue = (markers: MarkerItem[]) => {
    try {
      downloadMarkerSheets(mapId, markers);
    } catch (e) {
      toast(e instanceof Error ? e.message : '印刷用のファイルを作れませんでした', 'warn');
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
  const setYaw = (deg: number) => setForm((f) => ({ ...f, yawDeg: String(deg) }));
  const yawWord = form.mount === 'wall' ? '表が向いている向き' : '上辺が向いている向き';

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
          <div className="flex gap-1.5">
            <Btn size="sm" admin disabled={!book?.markers.length} title={book?.markers.length ? undefined : 'この地図にはマーカーがありません'} onClick={() => book && issue(book.markers)}>
              まとめて発行
            </Btn>
            <Btn
              size="sm"
              admin
              onClick={() => {
                setForm(emptyForm(book));
                setMode('add');
                setConfirming(false);
                setSel(null);
                setAdded(null);
              }}
            >
              ＋ 追加
            </Btn>
          </div>
        )
      }
      bodyClass="overflow-auto"
    >
      {props.error && <p className="px-4 py-2.5 text-sm text-red-600">{props.error}</p>}

      {mode !== 'view' ? (
        <form
          className="space-y-3 p-4"
          aria-label={mode === 'add' ? 'マーカーを足す' : 'マーカーを直す'}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <Field label="番号（0〜49）">
              <input aria-label="番号" className={inputCls} value={form.id} onChange={set('id')} disabled={mode === 'edit'} inputMode="numeric" />
            </Field>
            <Field label="貼り方">
              <select aria-label="貼り方" className={inputCls} value={form.mount} onChange={set('mount')}>
                <option value="wall">壁</option>
                <option value="floor">床</option>
              </select>
            </Field>
          </div>

          {/* 置く場所：地図を押して選ぶ（選んでいる間は、地図に置く姿が出る） */}
          <div role="status" aria-label="置く場所" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-700 dark:bg-amber-950">
            {draftX === undefined || draftY === undefined ? (
              <b className="text-amber-800 dark:text-amber-200">地図を押して、置く場所を選んでください</b>
            ) : (
              <>
                <b>
                  置く場所 ({draftX}, {draftY})
                </b>
                <span className="block text-xs text-slate-500">地図を押すと、置き直せます</span>
              </>
            )}
          </div>

          {/* 向き：ボタンで大まかに選び、つまみで合わせる */}
          <div>
            <p className="mb-1 flex items-baseline gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
              向き（{yawWord}）
              <span aria-label="今の向き" className="text-sm text-amber-700 dark:text-amber-300">
                {draftYaw === undefined ? 'まだ選んでいません' : `${draftYaw} 度`}
              </span>
            </p>
            <div className="mb-2 flex gap-1">
              {DIRECTIONS.map((d) => (
                <Btn key={d.deg} type="button" size="sm" aria-label={`向きを${d.label}にする`} onClick={() => setYaw(d.deg)} className={cx('flex-1', draftYaw === d.deg && 'ring-2 ring-amber-500')}>
                  {d.arrow} {d.label}
                </Btn>
              ))}
            </div>
            <input type="range" aria-label="向きの調整" min={-180} max={180} step={5} value={draftYaw ?? 0} onChange={(e) => setYaw(Number(e.target.value))} className="w-full accent-amber-500" />
          </div>

          {/* 細かく決めたいときだけ、数で入れる */}
          <details className="rounded-md border border-slate-200 dark:border-slate-700">
            <summary className="cursor-pointer px-3 py-2 text-xs font-bold text-slate-600 dark:text-slate-300">数値で細かく入れる</summary>
            <div className="space-y-2 px-3 pb-3">
              <div className="grid grid-cols-2 gap-2">
                <Field label="x [m]">
                  <input aria-label="x" className={inputCls} value={form.x} onChange={set('x')} />
                </Field>
                <Field label="y [m]">
                  <input aria-label="y" className={inputCls} value={form.y} onChange={set('y')} />
                </Field>
              </div>
              {form.mount === 'wall' && (
                <Field label="下辺の高さ（床から黒い四角の下辺まで）[m]">
                  <input aria-label="下辺の高さ" className={inputCls} value={form.bottomM} onChange={set('bottomM')} />
                </Field>
              )}
              <Field label={`向き（${yawWord}）[度]`} hint="右が 0、上が 90、左が 180（-180〜180）">
                <input aria-label="向き" className={inputCls} value={form.yawDeg} onChange={set('yawDeg')} />
              </Field>
            </div>
          </details>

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
                {selected.heightM != null && `・下辺の高さ ${markerBottomHeightM(selected.heightM)} m`}・向き {selected.yawDeg} 度
              </p>
              <div className="mt-2 flex items-end gap-3">
                <MarkerPattern id={selected.id} />
                {admin && (
                  <div className="space-y-1.5 pb-1">
                    {added === selected.id && (
                      <p role="status" aria-label="続けて発行" className="text-xs text-emerald-700 dark:text-emerald-400">
                        マーカー {selected.id} を足しました。続けて、印刷用のファイルを発行できます
                      </p>
                    )}
                    <Btn size="sm" variant={added === selected.id ? 'pri' : 'default'} admin onClick={() => issue([selected])}>
                      発行（印刷用のファイル）
                    </Btn>
                    <p className="text-[11px] text-slate-500">B3 の紙に、実際のサイズで刷る</p>
                  </div>
                )}
              </div>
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
                if (m.id !== added) setAdded(null);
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
