// spec/settings/change-requests.feature のうち、端末の側（画面）が決めること。
// 一覧の並び・承認の数・処理中の申請の要約・最後に変えた人を運行管理システムが返すことは、
// 運行管理システムのシナリオのテスト（backend/test/scenarios/settings/change-requests.test.ts）が確かめる
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
import { SETTING_ITEMS, type ChangeRequest, type Role } from '../../shared/store/data';
import { S } from '../../shared/store/store';
import { ModalHost } from '../../app/Modals';
import { Settings } from './Settings';

beforeEach(() => {
  // 知らせ（toast）は 4 秒後に消える。テストのあとに残らないよう、偽の時計で走らせて片付ける
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(S, { requests: [], openReqs: [], changes: {}, modal: null, toasts: [], user: { id: '', name: '', role: 'VIEWER' } });
});

const login = (id: string, name: string, role: Role) => {
  S.user = { id, name, role };
};

/** 設定の画面を、その欄（/settings/<sub>）を開いて描く */
const open = (sub: string) =>
  render(
    <MemoryRouter initialEntries={[`/settings/${sub}`]}>
      <Routes>
        <Route path="/settings/:sub" element={<Settings />} />
      </Routes>
      <ModalHost />
    </MemoryRouter>,
  );

/** オペレーターAの「ログの保存期間」を 120 にする申請（申請したときの名前は ope_a） */
const request = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  id: 'r1',
  key: 'logRetention',
  label: 'ログの保存期間',
  rank: 1,
  cur: '90',
  value: '120',
  reason: '振り返りに使う',
  effect: '',
  rule: '',
  pledgedAt: null,
  status: 'PENDING',
  direct: false,
  requester: 'ope_a',
  requesterId: 'u-ope-a',
  reviews: [],
  approvals: 0,
  approvalsNeeded: 1,
  appliedValue: null,
  appliedBy: null,
  signature: null,
  appliedAt: null,
  at: Date.now(),
  updatedAt: Date.now(),
  ...over,
});

const myRequests = () => screen.getByText('あなたの申請').closest('section')!;

test('SETTINGS-084 閲覧者は、設定の変更の申請を始められないが、今の設定の値は見られる', () => {
  login('u-etsuran', 'etsuran', 'VIEWER');

  open('request');

  expect(screen.getByText('閲覧者は、設定の変更を申請できません。今の値は「現在の設定値」で見られます。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '申請する' })).not.toBeInTheDocument();
  expect(screen.queryByPlaceholderText('変更が必要になった理由を書いてください')).not.toBeInTheDocument();
});

test('SETTINGS-084 閲覧者に、全項目の今の値が示される', () => {
  login('u-etsuran', 'etsuran', 'VIEWER');

  open('values');

  for (const item of SETTING_ITEMS) expect(screen.getByText(item.label)).toBeInTheDocument();
});

test.each([
  ['取り下げると答える', '取り下げる', true],
  ['やめると答える', 'キャンセル', false],
] as const)('SETTINGS-098 申請者が取り下げようとしたら、取り下げる前に確かめを求め、確かめに%sと、確かめたときだけ取り下げる', (_, answer, withdrawn) => {
  login('u-ope-a', 'ope_a', 'OPERATOR');
  S.requests = [request()];
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  open('request');

  fireEvent.click(within(myRequests()).getByRole('button', { name: '取り下げ' }));

  // 取り下げる前に、確かめを求める（まだ取り下げない）
  expect(screen.getByText('申請を取り下げる')).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();

  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: answer }));

  if (withdrawn) expect(post).toHaveBeenCalledWith('/change-requests/r1/withdraw');
  else expect(post).not.toHaveBeenCalled();
});

test('SETTINGS-099 名前を変えられた申請者にも、自分の申請を示し、承認待ちなら取り下げられる（自分の申請かどうかは利用者 ID で見る）', () => {
  // 申請したときの名前は ope_a。そのあと ope_a2 に変えられた
  login('u-ope-a', 'ope_a2', 'OPERATOR');
  // 名前だけが今の名前と同じ、ほかの人の申請は、自分の申請として示さない
  S.requests = [request(), request({ id: 'r2', key: 'battWarn', label: 'バッテリー警告のしきい値', requester: 'ope_a2', requesterId: 'u-other' })];

  open('request');

  const rows = within(myRequests()).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(1);
  expect(within(rows[0]).getByText(/ログの保存期間/)).toBeInTheDocument();
  expect(within(rows[0]).getByRole('button', { name: '取り下げ' })).toBeInTheDocument();
});

test('SETTINGS-082 ほかの人の処理中の申請がある項目は、オペレーターにも、処理中の申請があることとその状態・申請者を示し、申請させない', () => {
  login('u-ope-b', 'ope_b', 'OPERATOR');
  // オペレーターBの申請の一覧には、オペレーターAの申請は無い。処理中の申請の要約だけがある
  S.openReqs = [{ key: SETTING_ITEMS[0].key, label: SETTING_ITEMS[0].label, status: 'PENDING', requester: 'ope_a', at: Date.now() }];

  open('request');

  expect(screen.getByText('この項目には処理中の申請があります（ope_a さん・承認待ち）。処理が終わるまで、新しい申請はできません。')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '申請する' })).toBeDisabled();
});

test('SETTINGS-100 今の設定の値には、項目ごとに、最後に変えた人と変えた日時を、閲覧者にも示す', () => {
  login('u-etsuran', 'etsuran', 'VIEWER');
  S.values.logRetention = '120';
  S.changes = { logRetention: { by: 'kanri_b', at: new Date(2026, 11, 3, 15, 0).getTime() } };

  open('values');

  const row = screen.getByText('ログの保存期間').closest('tr')!;
  expect(within(row).getByText('kanri_b')).toBeInTheDocument();
  expect(within(row).getByText(/12\/3 15:00/)).toBeInTheDocument();
});
