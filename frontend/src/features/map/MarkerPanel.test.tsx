// 地図・地点の画面のマーカーの欄（端末の側。spec/map/marker-editing.feature の MAP-062・064・065・067・071・072、
// marker-printing.feature の MAP-091・093〜096・098）
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../shared/api/api';
import { S } from '../../shared/store/store';
import { MarkerPanel } from './MarkerPanel';
import { downloadMarkerSheets } from './markerSheetDownload';
import { markerNotice, type MarkerBook } from './markers';

/** マーカー 0 は下辺の高さ 0.05 m（運行管理システムとは中心の高さ 0.175 m でやりとりする） */
const BOOK: MarkerBook = { mapId: 'warehouse_a', revision: 1, markers: [{ id: 0, mount: 'wall', x: -13.5, y: 1.0, heightM: 0.175, yawDeg: 90 }] };

function renderPanel(role: 'ADMIN' | 'OPERATOR' | 'VIEWER', sel: number | null = 0, book: MarkerBook = BOOK) {
  S.user = { id: 'u1', name: 'kanri_a', role };
  const onSaved = vi.fn();
  const onDraft = vi.fn();
  const panel = (picked: { x: number; y: number } | null) => <MarkerPanel mapId="warehouse_a" book={book} error="" onSaved={onSaved} sel={sel} setSel={() => undefined} picked={picked} onDraft={onDraft} />;
  const { rerender } = render(panel(null));
  /** 地図を押して置く場所を選んだことにする */
  const pick = (x: number, y: number) => rerender(panel({ x, y }));
  return { onSaved, onDraft, pick };
}

vi.mock('./markerSheetDownload', () => ({ downloadMarkerSheets: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(downloadMarkerSheets).mockClear();
});

describe('消す前の確かめ', () => {
  test('MAP-065 管理者がマーカーの位置を消そうとしたら、消す前に確かめを求め、まだ消さない', () => {
    const del = vi.spyOn(api, 'delete');
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    expect(screen.getByRole('alertdialog', { name: '消す前の確かめ' })).toHaveTextContent('warehouse_a のマーカー 0 の位置を消してよいですか？');
    expect(del).not.toHaveBeenCalled();
  });

  test('MAP-066 確かめに消すと答えたら、運行管理システムに消すよう頼む', async () => {
    const del = vi.spyOn(api, 'delete').mockResolvedValue({ data: { ...BOOK, revision: 2, markers: [] } });
    const { onSaved } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith({ ...BOOK, revision: 2, markers: [] }));
    expect(del).toHaveBeenCalledWith('/maps/warehouse_a/markers/0', { params: { revision: 1 } });
  });

  test('MAP-067 管理者が確かめにやめると答えたら、マーカーの位置は消さず、何も変わらない', () => {
    const del = vi.spyOn(api, 'delete');
    const { onSaved } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(del).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('だれが何をできるか', () => {
  test.each(['OPERATOR', 'VIEWER'] as const)('MAP-071・072 %s は、マーカーの一覧を見られるが、足す・直す・消すはできない', (role) => {
    renderPanel(role);
    expect(screen.getByRole('button', { name: /^マーカー 0/ })).toBeInTheDocument();
    for (const name of ['＋ 追加', '直す', '消す']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  test('MAP-062 管理者がマーカーを足したら、運行管理システムが返した一覧にする。断られたら、その文を出す', async () => {
    const post = vi
      .spyOn(api, 'post')
      .mockRejectedValueOnce(Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { error: '壁に貼るマーカーは、地図の壁から 0.3 m 以内に置いてください' } } }));
    renderPanel('ADMIN', null);
    fireEvent.click(screen.getByRole('button', { name: '＋ 追加' }));
    fireEvent.change(screen.getByLabelText('番号'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('x'), { target: { value: '-13.0' } });
    fireEvent.change(screen.getByLabelText('y'), { target: { value: '8.0' } });
    fireEvent.change(screen.getByLabelText('向き'), { target: { value: '180' } });
    fireEvent.click(screen.getByRole('button', { name: '足す' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('壁に貼るマーカーは、地図の壁から 0.3 m 以内に置いてください');
    expect(post).toHaveBeenCalledWith('/maps/warehouse_a/markers', { revision: 1, marker: { id: 1, mount: 'wall', x: -13, y: 8, heightM: 0.175, yawDeg: 180 } });
  });
});

describe('地図で置く場所を選ぶ（端末の側）', () => {
  test('足し始めたら、まだ使っていない番号を入れ、地図を押すよう促し、置く姿を地図に渡す', () => {
    const { onDraft } = renderPanel('ADMIN', null);
    fireEvent.click(screen.getByRole('button', { name: '＋ 追加' }));
    expect(screen.getByLabelText('番号')).toHaveValue('1');
    expect(screen.getByRole('status', { name: '置く場所の選び方' })).toHaveTextContent('地図を押して、置く場所を選んでください');
    expect(onDraft).toHaveBeenLastCalledWith({ editingId: undefined, mount: 'wall', x: undefined, y: undefined, yawDeg: undefined });
  });

  test('地図で選んだ場所と、向きのボタン・上げ下げのボタンで決めた向きで足す', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: BOOK });
    const { onDraft, pick } = renderPanel('ADMIN', null);
    fireEvent.click(screen.getByRole('button', { name: '＋ 追加' }));
    pick(-13.5, 13.5);
    expect(screen.getByLabelText('x')).toHaveValue('-13.5');
    expect(screen.getByLabelText('y')).toHaveValue('13.5');
    expect(screen.getByRole('status', { name: '置く場所の選び方' })).toHaveTextContent('地図を押しても、置き直せます');
    fireEvent.click(screen.getByRole('button', { name: '向きを左にする' }));
    expect(screen.getByLabelText('向き')).toHaveValue('180');
    fireEvent.click(screen.getByRole('button', { name: '向きを下げる' }));
    expect(onDraft).toHaveBeenLastCalledWith({ editingId: undefined, mount: 'wall', x: -13.5, y: 13.5, yawDeg: 175 });
    fireEvent.click(screen.getByRole('button', { name: '足す' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/maps/warehouse_a/markers', { revision: 1, marker: { id: 1, mount: 'wall', x: -13.5, y: 13.5, heightM: 0.175, yawDeg: 175 } }));
  });

  test('上げ下げのボタンで、数を一目盛りずつ変える。向きは 180 度を超えたら -180 度の側へ回り、下辺の高さは範囲の外へ出ない', () => {
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    fireEvent.click(screen.getByRole('button', { name: 'xを上げる' }));
    expect(screen.getByLabelText('x')).toHaveValue('-13.4');
    fireEvent.click(screen.getByRole('button', { name: '向きを左にする' }));
    fireEvent.click(screen.getByRole('button', { name: '向きを上げる' }));
    expect(screen.getByLabelText('向き')).toHaveValue('-175');
    fireEvent.click(screen.getByRole('button', { name: '下辺の高さを下げる' }));
    expect(screen.getByLabelText('下辺の高さ')).toHaveValue('0.05');
    fireEvent.click(screen.getByRole('button', { name: '下辺の高さを上げる' }));
    expect(screen.getByLabelText('下辺の高さ')).toHaveValue('0.1');
  });

  test('床に貼るときは、下辺の高さの行を出さない', () => {
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    fireEvent.click(screen.getByRole('button', { name: '床' }));
    expect(screen.getByRole('button', { name: '床' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText('下辺の高さ')).toBeNull();
  });

  test('直している間は、直しているマーカーの番号を地図に渡し、やめたら置く姿を消す', () => {
    const { onDraft } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    expect(onDraft).toHaveBeenLastCalledWith({ editingId: 0, mount: 'wall', x: -13.5, y: 1, yawDeg: 90 });
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(onDraft).toHaveBeenLastCalledWith(null);
  });
});

describe('下辺の高さ（端末の側）', () => {
  test('MAP-072 選んだマーカーの高さを、下辺の高さで見せる', () => {
    renderPanel('VIEWER');
    expect(screen.getByLabelText('マーカー 0 の位置')).toHaveTextContent('下辺の高さ0.05 m');
  });

  test('MAP-064 管理者が下辺の高さを 0.20 m に直したら、中心の高さ 0.325 m にして運行管理システムに頼む', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: BOOK });
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    expect(screen.getByLabelText('下辺の高さ')).toHaveValue('0.05');
    fireEvent.change(screen.getByLabelText('下辺の高さ'), { target: { value: '0.20' } });
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    await vi.waitFor(() => expect(put).toHaveBeenCalledWith('/maps/warehouse_a/markers/0', { revision: 1, marker: { id: 0, mount: 'wall', x: -13.5, y: 1, heightM: 0.325, yawDeg: 90 } }));
  });
});

test('MAP-062 マーカーの位置が直されたら、直した人を除く全員に、直した人の名前を付けて知らせる', () => {
  const e = { mapId: 'warehouse_a', action: 'ADD', markerId: 1, revision: 2, byUserId: 'u1', byName: 'kanri_a' } as const;
  expect(markerNotice(e, 'u2')).toBe('warehouse_a のマーカー 1 が足されました（kanri_a）');
  expect(markerNotice(e, 'u1')).toBeNull();
});

describe('マーカーの模様と発行（端末の側。marker-printing.feature）', () => {
  const TWO: MarkerBook = { ...BOOK, markers: [...BOOK.markers, { id: 1, mount: 'wall', x: -13.5, y: 13.5, heightM: 0.175, yawDeg: 180 }] };

  test.each(['ADMIN', 'OPERATOR', 'VIEWER'] as const)('MAP-091 %s がマーカー 1 を選んだら、番号 1 の模様が出る', (role) => {
    renderPanel(role, 1, TWO);
    expect(screen.getByRole('img', { name: '番号 1 のマーカーの模様' })).toBeInTheDocument();
  });

  test('MAP-093 管理者がマーカー 1 を発行したら、そのマーカーの印刷用のファイルを作る', () => {
    renderPanel('ADMIN', 1, TWO);
    fireEvent.click(screen.getByRole('button', { name: '発行（印刷用のファイル）' }));
    expect(downloadMarkerSheets).toHaveBeenCalledWith('warehouse_a', [TWO.markers[1]]);
  });

  test('MAP-094 管理者がまとめて発行したら、地図のマーカーすべての印刷用のファイルを作る', () => {
    renderPanel('ADMIN', null, TWO);
    fireEvent.click(screen.getByRole('button', { name: 'まとめて発行' }));
    expect(downloadMarkerSheets).toHaveBeenCalledWith('warehouse_a', TWO.markers);
  });

  test('MAP-095 マーカーの無い地図では、まとめて発行できない', () => {
    renderPanel('ADMIN', null, { ...BOOK, markers: [] });
    const bulk = screen.getByRole('button', { name: 'まとめて発行' });
    expect(bulk).toBeDisabled();
    fireEvent.click(bulk);
    expect(downloadMarkerSheets).not.toHaveBeenCalled();
  });

  test('MAP-096 管理者がマーカーを足したら、続けてそのマーカーを発行できることを示す。直したときは示さない', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: TWO });
    vi.spyOn(api, 'put').mockResolvedValue({ data: TWO });
    let sel: number | null = null;
    S.user = { id: 'u1', name: 'kanri_a', role: 'ADMIN' };
    const panel = (book: MarkerBook, picked: { x: number; y: number } | null) => (
      <MarkerPanel mapId="warehouse_a" book={book} error="" onSaved={() => undefined} sel={sel} setSel={(id) => (sel = id)} picked={picked} onDraft={() => undefined} />
    );
    const { rerender } = render(panel(BOOK, null));
    fireEvent.click(screen.getByRole('button', { name: '＋ 追加' }));
    rerender(panel(BOOK, { x: -13.5, y: 13.5 }));
    fireEvent.click(screen.getByRole('button', { name: '向きを左にする' }));
    fireEvent.click(screen.getByRole('button', { name: '足す' }));
    await vi.waitFor(() => expect(sel).toBe(1));
    rerender(panel(TWO, null));
    expect(screen.getByRole('status', { name: '続けて発行' })).toHaveTextContent('マーカー 1 を足しました。続けて、印刷用のファイルを発行できます');

    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: '足す' })).toBeNull());
    rerender(panel(TWO, null));
    expect(screen.queryByRole('status', { name: '続けて発行' })).toBeNull();
  });

  test.each(['OPERATOR', 'VIEWER'] as const)('MAP-098 %s には、模様を見せるが、発行はさせない', (role) => {
    renderPanel(role, 1, TWO);
    expect(screen.getByRole('img', { name: '番号 1 のマーカーの模様' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '発行（印刷用のファイル）' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'まとめて発行' })).toBeNull();
  });
});
