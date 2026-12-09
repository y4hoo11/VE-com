// 地図・地点の画面のマーカーの欄（端末の側。spec/map/marker-editing.feature の MAP-062・065・067・071・072）
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../shared/api/api';
import { S } from '../../shared/store/store';
import { MarkerPanel } from './MarkerPanel';
import { markerNotice, type MarkerBook } from './markers';

const BOOK: MarkerBook = { mapId: 'warehouse_a', revision: 1, markers: [{ id: 0, mount: 'wall', x: -13.5, y: 1.0, heightM: 0.15, yawDeg: 90 }] };

function renderPanel(role: 'ADMIN' | 'OPERATOR' | 'VIEWER', sel: number | null = 0) {
  S.user = { id: 'u1', name: 'kanri_a', role };
  const onSaved = vi.fn();
  render(<MarkerPanel mapId="warehouse_a" book={BOOK} error="" onSaved={onSaved} sel={sel} setSel={() => undefined} picked={null} picking={false} setPicking={() => undefined} />);
  return { onSaved };
}

afterEach(() => vi.restoreAllMocks());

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
    expect(screen.getByText('M0')).toBeInTheDocument();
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
    expect(post).toHaveBeenCalledWith('/maps/warehouse_a/markers', { revision: 1, marker: { id: 1, mount: 'wall', x: -13, y: 8, heightM: 0.15, yawDeg: 180 } });
  });
});

test('MAP-062 マーカーの位置が直されたら、直した人を除く全員に、直した人の名前を付けて知らせる', () => {
  const e = { mapId: 'warehouse_a', action: 'ADD', markerId: 1, revision: 2, byUserId: 'u1', byName: 'kanri_a' } as const;
  expect(markerNotice(e, 'u2')).toBe('warehouse_a のマーカー 1 が足されました（kanri_a）');
  expect(markerNotice(e, 'u1')).toBeNull();
});
