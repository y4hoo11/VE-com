// spec/auth/login.feature のうち、ログインの画面（端末の側）で確かめるところ。
//   - AUTH-003：空の入力を、運行管理システムに送らずに、運行管理システムと同じ文で断る
//   - AUTH-004・010・012・030・040：ログインが切れて戻ったログインの画面に、その理由を出す
// 運行管理システムの側は、backend/test/scenarios/auth/login.test.ts
import { afterEach, expect, test, vi } from 'vitest';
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

test.each([
  { label: 'ユーザー名', username: '', password: 'tanaka-pass1' },
  { label: 'ユーザー名（空白だけ）', username: '   ', password: 'tanaka-pass1' },
  { label: 'パスワード', username: 'tanaka', password: '' },
])('AUTH-003 端末の側で、$label が空なら、同じ文で断り、運行管理システムに送らない', ({ username, password }) => {
  const post = vi.spyOn(api, 'post');
  renderLogin();

  fireEvent.change(screen.getByLabelText('ユーザー名'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('パスワード'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'ログイン' }));

  expect(screen.getByRole('alert')).toHaveTextContent('ユーザー名とパスワードを入力してください');
  expect(post).not.toHaveBeenCalled();
});

test('AUTH-003 ブラウザの入力の確かめ（「このフィールドを入力してください」など）を使わない', () => {
  const { container } = renderLogin();
  expect(container.querySelector('form')).toHaveAttribute('novalidate');
});

test.each([
  { id: 'AUTH-004', notice: 'ログインの有効期限が切れました。もう一度ログインしてください' },
  { id: 'AUTH-010', notice: '別の端末でログインされたため、この端末はログアウトしました' },
  { id: 'AUTH-012', notice: '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください' },
  { id: 'AUTH-030', notice: 'パスワードが変わったため、この端末はログアウトしました。新しいパスワードでログインしてください' },
  { id: 'AUTH-040', notice: 'パスワードが変わったため、この端末はログアウトしました。新しいパスワードでログインしてください' },
])('$id ログインが切れて戻ったログインの画面に、その理由を1回だけ出す', ({ notice }) => {
  sessionStorage.setItem(LOGIN_NOTICE_KEY, notice);

  renderLogin();

  expect(screen.getByRole('alert')).toHaveTextContent(notice);
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
});
