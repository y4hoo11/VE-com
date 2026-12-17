// spec/settings/setting-values.feature のうち、端末の側（画面）が決めること。
// 運行管理システムが断ること（SETTINGS-060・061）は、運行管理システムのシナリオのテスト（backend/test/scenarios/settings/setting-values.test.ts）が確かめる。
// 文と決まりそのものは shared/store/settingValue.test.ts が確かめる
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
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

test('SETTINGS-065 端末の側でも、運行管理システムと同じ表・同じ文で、範囲の外の値（バッテリー警告 60）の申請を断り、運行管理システムには送らない', () => {
  S.user = { id: 'u-kanri-a', name: 'kanri_a', role: 'ADMIN' };
  // 「バッテリー警告」は 30 で、処理中の申請は無い
  S.values.battWarn = '30';
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(
    <MemoryRouter initialEntries={['/settings/request']}>
      <Routes>
        <Route path="/settings/:sub" element={<Settings />} />
      </Routes>
      <ModalHost />
    </MemoryRouter>,
  );

  // 「バッテリー警告」を 60 に、理由と効果を付けて申請する
  fireEvent.change(screen.getByLabelText('変更する項目'), { target: { value: 'battWarn' } });
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '60' } });
  fireEvent.change(screen.getByPlaceholderText('変更が必要になった理由を書いてください'), { target: { value: '早めに気づきたい' } });
  fireEvent.change(screen.getByPlaceholderText('変更によって見込める効果を書いてください'), { target: { value: '電池切れで止まる車両が減る' } });
  fireEvent.click(screen.getByRole('button', { name: '申請する' }));

  expect(S.toasts.map((t) => t.msg)).toEqual(['バッテリー警告のしきい値は 10〜50 の範囲で入力してください']);
  // 申請は運行管理システムに届かない
  expect(post).not.toHaveBeenCalled();
});
