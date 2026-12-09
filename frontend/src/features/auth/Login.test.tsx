// ログインの画面（端末の側）。AUTH-003 の空の入力と、ログインが切れた理由の表示（AUTH-004・010・012）
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Login } from './Login';
import { AuthProvider } from './AuthContext';
import { api, LOGIN_NOTICE_KEY } from '../../shared/api/api';

const renderLogin = () =>
  render(
    <AuthProvider>
      <Login />
    </AuthProvider>,
  );

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('AUTH-003 端末の側で、ユーザー名が空・空白だけ、またはパスワードが空なら、同じ文で断り、運行管理システムに送らない', () => {
  test.each([
    ['ユーザー名', '', 'tanaka-pass1'],
    ['ユーザー名（空白だけ）', '   ', 'tanaka-pass1'],
    ['パスワード', 'tanaka', ''],
  ])('%s が空', (_label, username, password) => {
    const post = vi.spyOn(api, 'post');
    renderLogin();
    fireEvent.change(screen.getByLabelText('ユーザー名'), { target: { value: username } });
    fireEvent.change(screen.getByLabelText('パスワード'), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: 'ログイン' }));
    expect(screen.getByRole('alert')).toHaveTextContent('ユーザー名とパスワードを入力してください');
    expect(post).not.toHaveBeenCalled();
  });
});

test.each([
  ['AUTH-004', 'ログインの有効期限が切れました。もう一度ログインしてください'],
  ['AUTH-010', '別の端末でログインされたため、この端末はログアウトしました'],
  ['AUTH-012', '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください'],
])('%s ログインが切れて戻ったログインの画面に、その理由を1回だけ出す', (_id, notice) => {
  sessionStorage.setItem(LOGIN_NOTICE_KEY, notice);
  renderLogin();
  expect(screen.getByRole('alert')).toHaveTextContent(notice);
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
});
