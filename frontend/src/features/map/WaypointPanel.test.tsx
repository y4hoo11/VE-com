// 地図・地点の画面の地点の欄（端末の側。spec/map/waypoint-editing.feature の MAP-043・045・047・051・059・102、
// active-map.feature の MAP-041）
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../shared/api/api';
import { S } from '../../shared/store/store';
import { WaypointPanel } from './WaypointPanel';
import { waypointNotice, type WaypointBook } from './waypoints';

const DOCK_A = { name: 'Dock-A', x: -11.93, y: 20.47, thetaDeg: 90, aliases: ['入荷口A'], charger: false };
const BOOK: WaypointBook = { mapId: 'warehouse_a', revision: 1, waypoints: [DOCK_A] };
const VEHICLE_NOT_READY = '車両はまだ地点の一覧を受け取れません。ここで直した地点は、車両側の地点のファイルにも書いてください';

function renderPanel(role: 'ADMIN' | 'OPERATOR' | 'VIEWER', sel: string | null = 'Dock-A', book: WaypointBook = BOOK) {
  S.user = { id: 'u1', name: 'kanri_a', role };
  const onSaved = vi.fn();
  const onDraft = vi.fn();
  const panel = (picked: { x: number; y: number } | null) => (
    <WaypointPanel mapId="warehouse_a" book={book} error="" onSaved={onSaved} sel={sel} setSel={() => undefined} picked={picked} onDraft={onDraft} />
  );
  const { rerender } = render(panel(null));
  /** 地図を押して置く場所を選んだことにする */
  const pick = (x: number, y: number) => rerender(panel({ x, y }));
  return { onSaved, onDraft, pick };
}

const refused = (status: number, data: unknown) => Object.assign(new Error(String(status)), { isAxiosError: true, response: { status, data } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('消す前の確かめ', () => {
  test('MAP-045 管理者が地点を消そうとしたら、消す前に確かめを求め、まだ消さない', () => {
    const del = vi.spyOn(api, 'delete');
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    expect(screen.getByRole('alertdialog', { name: '消す前の確かめ' })).toHaveTextContent('warehouse_a の地点 Dock-A を消してよいですか？');
    expect(del).not.toHaveBeenCalled();
  });

  test('MAP-058 確かめに消すと答えたら、運行管理システムに消すよう頼む', async () => {
    const del = vi.spyOn(api, 'delete').mockResolvedValue({ data: { ...BOOK, revision: 2, waypoints: [] } });
    const { onSaved } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith({ ...BOOK, revision: 2, waypoints: [] }));
    expect(del).toHaveBeenCalledWith('/maps/warehouse_a/waypoints/Dock-A', { params: { revision: 1 } });
  });

  test('MAP-059 管理者が確かめにやめると答えたら、地点は消さず、何も変わらない', () => {
    const del = vi.spyOn(api, 'delete');
    const { onSaved } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(del).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  test('MAP-047 タスクが使っていて断られたら、その文と、使っているタスクを示す', async () => {
    const error = 'この地点はタスク（タスクX）が使っているので、変えられません。タスクが終わるか、タスクを取り消すか中止してから変えてください';
    vi.spyOn(api, 'delete').mockRejectedValue(refused(409, { error, tasks: [{ id: 't1', title: 'タスクX' }] }));
    renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(error);
    expect(screen.getByRole('list', { name: 'この地点を使っているタスク' })).toHaveTextContent('タスクX');
  });
});

describe('だれが何をできるか', () => {
  test.each(['OPERATOR', 'VIEWER'] as const)('MAP-051 %s は、地点の一覧を見られるが、足す・直す・消すはできない', (role) => {
    renderPanel(role);
    expect(screen.getByRole('button', { name: /^Dock-A/ })).toBeInTheDocument();
    for (const name of ['＋ 追加', '直す', '消す']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  test('MAP-043・102 管理者が地点を足すときは、車両がまだ受け取れないことを示し、地図で選んだ場所で足す', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ...BOOK, revision: 2 } });
    const { onSaved, onDraft, pick } = renderPanel('ADMIN', null);
    fireEvent.click(screen.getByRole('button', { name: '＋ 追加' }));
    expect(onDraft).toHaveBeenLastCalledWith({ editingName: undefined, name: '', x: undefined, y: undefined, thetaDeg: undefined, charger: false });
    expect(screen.getByRole('note', { name: '車両への届き方' })).toHaveTextContent(VEHICLE_NOT_READY);
    expect(screen.getByRole('status', { name: '置く場所の選び方' })).toHaveTextContent('地図を押して、置く場所を選んでください');
    pick(3, 1.5);
    // 地図で選んだ場所に、置こうとしている地点を描く
    expect(onDraft).toHaveBeenLastCalledWith(expect.objectContaining({ x: 3, y: 1.5 }));
    fireEvent.change(screen.getByLabelText('名前'), { target: { value: 'Dock-C' } });
    fireEvent.change(screen.getByLabelText('別名'), { target: { value: '出荷口C、C口' } });
    fireEvent.change(screen.getByLabelText('向き'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: '足す' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/maps/warehouse_a/waypoints', { revision: 1, waypoint: { name: 'Dock-C', aliases: ['出荷口C', 'C口'], x: 3, y: 1.5, thetaDeg: 90, charger: false } });
    expect(onDraft).toHaveBeenLastCalledWith(null);
  });

  test('MAP-044・102 管理者が地点を直すときも、車両がまだ受け取れないことを示し、直す前の名前で頼む', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { ...BOOK, revision: 2 } });
    const { onDraft } = renderPanel('ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    // 直すときは、今の場所に置こうとしている地点を描き、元の地点を薄くするため直す前の名前を知らせる
    expect(onDraft).toHaveBeenLastCalledWith({ editingName: 'Dock-A', name: 'Dock-A', x: -11.93, y: 20.47, thetaDeg: 90, charger: false });
    expect(screen.getByRole('note', { name: '車両への届き方' })).toHaveTextContent(VEHICLE_NOT_READY);
    fireEvent.change(screen.getByLabelText('名前'), { target: { value: 'Dock-A1' } });
    fireEvent.click(screen.getByLabelText('充電の印'));
    fireEvent.click(screen.getByRole('button', { name: '直す' }));
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    expect(put).toHaveBeenCalledWith('/maps/warehouse_a/waypoints/Dock-A', { revision: 1, waypoint: { ...DOCK_A, name: 'Dock-A1', charger: true } });
  });
});

test.each([
  ['ADMIN', 'この地図には地点がありません。地点を足してください'],
  ['OPERATOR', 'この地図には地点がありません。管理者に地点を足してもらってください'],
  ['VIEWER', 'この地図には地点がありません。管理者に地点を足してもらってください'],
] as const)('MAP-041 地点が無い地図では、地点を示さず、%s に「%s」と示す', (role, text) => {
  renderPanel(role, null, { mapId: 'warehouse_a', revision: 0, waypoints: [] });
  expect(screen.getByRole('status', { name: '地点が無い' })).toHaveTextContent(text);
  expect(screen.getByLabelText('地点の一覧')).toBeEmptyDOMElement();
});

test('MAP-043 地点が直されたら、直した人を除く全員に、直した人の名前を付けて知らせる', () => {
  const e = { mapId: 'warehouse_a', action: 'ADD' as const, name: 'Dock-C', newName: 'Dock-C', revision: 2, byUserId: 'u1', byName: 'kanri_a' };
  expect(waypointNotice(e, 'u2')).toBe('warehouse_a に地点 Dock-C が足されました（kanri_a）');
  expect(waypointNotice(e, 'u1')).toBeNull();
});
