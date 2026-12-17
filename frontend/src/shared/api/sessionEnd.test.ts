// spec/auth/login.feature のうち、ログインが切れたときの端末の側の動き（AUTH-004・005・010・012）。
// 運行管理システムが返す理由の文を残してから、ログインの画面に戻す（ログインの画面が文を出すところは features/auth/Login.test.tsx）
import { afterEach, expect, test, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { api, AUTH_EXPIRED_EVENT, LOGIN_NOTICE_KEY } from './api';
import { socket } from './socket';

const EXPIRED = 'ログインの有効期限が切れました。もう一度ログインしてください';
const REPLACED = '別の端末でログインされたため、この端末はログアウトしました';
const RESTARTED = '運行管理システムが再起動したため、ログアウトしました。もう一度ログインしてください';

/** 401 を返す運行管理システムの代わり */
const reject401 = (data: unknown) => async (config: InternalAxiosRequestConfig) => {
  throw new AxiosError('401', 'ERR_BAD_REQUEST', config, null, { status: 401, statusText: 'Unauthorized', data, headers: {}, config: { ...config, headers: new AxiosHeaders() } });
};

/** ログインの画面に戻す合図（AuthContext が受けてログアウトする）を数える */
const listenExpired = () => {
  const fired = vi.fn();
  window.addEventListener(AUTH_EXPIRED_EVENT, fired);
  return fired;
};

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

test('AUTH-004 タスクの一覧を見ようとして、期限切れで断られたら、理由を残してログインの画面に戻す', async () => {
  const fired = listenExpired();
  await expect(api.get('/tasks', { adapter: reject401({ error: EXPIRED, notice: EXPIRED }) })).rejects.toThrow();
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe(EXPIRED);
  expect(fired).toHaveBeenCalledTimes(1);
});

test('AUTH-010 前の端末で操作して、別の端末でログインされたと断られたら、理由を残してログインの画面に戻す', async () => {
  const fired = listenExpired();
  await expect(api.get('/tasks', { adapter: reject401({ error: REPLACED, notice: REPLACED }) })).rejects.toThrow();
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe(REPLACED);
  expect(fired).toHaveBeenCalledTimes(1);
});

test('AUTH-010 別の端末でログインされたとリアルタイムの接続で知らされたら、理由を残してログインの画面に戻す', () => {
  const fired = listenExpired();
  for (const l of socket.listeners('session:replaced')) l();
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe(REPLACED);
  expect(fired).toHaveBeenCalledTimes(1);
});

test('AUTH-012 リアルタイムの接続が、再起動の前のログインとして断られたら、理由を残してログインの画面に戻す', () => {
  const fired = listenExpired();
  const err = Object.assign(new Error('unauthorized'), { data: { notice: RESTARTED } });
  for (const l of socket.listeners('connect_error')) l(err);
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe(RESTARTED);
  expect(fired).toHaveBeenCalledTimes(1);
});

test('理由の文が無い 401（偽のトークンなど）なら、知らせを残さずにログインの画面に戻す', async () => {
  const fired = listenExpired();
  await expect(api.get('/tasks', { adapter: reject401({ error: 'ログインの有効期限が切れたか、無効なトークンです' }) })).rejects.toThrow();
  expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
  expect(fired).toHaveBeenCalledTimes(1);
});

test('AUTH-005 役割が変わって運行管理システムからリアルタイムの接続を切られたら、端末は自分でつなぎ直す', () => {
  const connect = vi.spyOn(socket, 'connect').mockReturnValue(socket);
  for (const l of socket.listeners('disconnect')) l('io server disconnect');
  expect(connect).toHaveBeenCalledTimes(1);
});
