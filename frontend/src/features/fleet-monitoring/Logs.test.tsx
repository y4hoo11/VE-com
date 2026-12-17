// spec/fleet-monitoring/vehicle-reports.feature の FLEET-090・091・093・113（車両の記録の画面の、絞り込み・絞り込みの初めの形・重さを選ばないとき・一度に示す件数）。
// 運行管理システムへの問い合わせ（GET /api/logs）は、ここでは決まった答えを返すものに置き換える。
// 運行管理システムが絞り込むところは、運行管理システムのシナリオのテスト（backend/test/scenarios/fleet-monitoring/vehicles-api.test.ts）が確かめる
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../shared/api/api';
import { S } from '../../shared/store/store';
import type { Vehicle } from '../../shared/store/data';
import { Logs } from './Logs';

const NOW = new Date('2026-12-03T12:00:00+09:00');
const TOTAL = 250;

type Params = Record<string, string | number>;
let requests: Params[] = [];

/** 新しい順に並んだ AGV-01 の記録（1件目が一番新しい）のうち、offset から limit 件を返す */
function answer(params: Params) {
  const offset = Number(params.offset);
  const limit = Number(params.limit);
  const n = Math.max(0, Math.min(limit, TOTAL - offset));
  const data = Array.from({ length: n }, (_, i) => {
    const k = offset + i + 1; // 新しい順で何件目か
    return { id: String(k), vehicleId: 'AGV-01', level: 'INFO', message: `記録 ${k} 件目`, details: null, timestamp: new Date(NOW.getTime() - k * 60_000).toISOString() };
  });
  return { data, headers: { 'x-total-count': String(TOTAL) } };
}

const userAtStart = S.user;

beforeEach(() => {
  // 日時だけを止める（画面は、文字を打ち終わるのと、問い合わせを始めるのを、時間で待つので、待つ仕組みは本物を使う）
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  S.user = { id: 'tanaka', name: 'tanaka', role: 'OPERATOR' };
  S.vehicles = [{ id: 'AGV-01', name: '1号機' } as Vehicle];
  requests = [];
  vi.spyOn(api, 'get').mockImplementation((async (url: string, cfg?: { params?: Params }) => {
    if (url !== '/logs') throw new Error(`思っていない問い合わせ: ${url}`);
    requests.push(cfg?.params ?? {});
    return answer(cfg?.params ?? {});
  }) as typeof api.get);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  S.user = userAtStart;
  S.vehicles = [];
  S.logs = [];
  S.toasts = [];
});

const messages = () => screen.queryAllByText(/^記録 \d+ 件目$/).map((el) => el.textContent);
const levelBox = (label: string) => screen.getByRole('checkbox', { name: label }) as HTMLInputElement;

test('FLEET-090 車両の記録を、車両・重さ・期間・文字で絞り込むと、合う記録だけを新しい順に示す', async () => {
  S.user = { id: 'yamada', name: 'yamada', role: 'VIEWER' };
  S.vehicles = [{ id: 'AGV-01', name: '1号機' } as Vehicle, { id: 'AGV-02', name: '2号機' } as Vehicle];
  // 運行管理システムは、絞り込みに合う2件を新しい順に返す（絞り込むところは backend の vehicles-api.test.ts）
  const matched = [
    { id: 'a', vehicleId: 'AGV-01', level: 'ERROR', message: 'タスク [部品運搬] の自動割り当てに失敗しました', details: null, timestamp: new Date('2026-12-03T11:00:00+09:00').toISOString() },
    { id: 'b', vehicleId: 'AGV-01', level: 'ERROR', message: 'タスク [空箱回収] の自動割り当てに失敗しました', details: null, timestamp: new Date('2026-12-03T09:00:00+09:00').toISOString() },
  ];
  vi.mocked(api.get).mockImplementation((async (_url: string, cfg?: { params?: Params }) => {
    requests.push(cfg?.params ?? {});
    // 文字を入れ終わる前の頼み（絞り込みの途中）には、空で答える
    return cfg?.params?.q ? { data: matched, headers: { 'x-total-count': '2' } } : { data: [], headers: { 'x-total-count': '0' } };
  }) as typeof api.get);
  render(<Logs />);

  fireEvent.change(screen.getByDisplayValue('すべての車両'), { target: { value: 'AGV-01' } });
  fireEvent.click(levelBox('お知らせ'));
  fireEvent.click(levelBox('警告'));
  fireEvent.change(screen.getByDisplayValue('直近24時間'), { target: { value: 'day' } });
  fireEvent.change(screen.getByPlaceholderText('メッセージで検索'), { target: { value: '自動割り当て' } });

  // 運行管理システムに、車両・重さ・期間の始まり（24時間前）・文字を指定して頼む
  await waitFor(() => expect(screen.getByText('2件')).toBeInTheDocument());
  expect(requests[requests.length - 1]).toEqual({
    vehicleId: 'AGV-01',
    level: 'ERROR',
    from: new Date('2026-12-02T12:00:00+09:00').toISOString(),
    q: '自動割り当て',
    offset: 0,
    limit: 100,
  });
  // 2件が、新しい順に示される
  expect(screen.getAllByText(/の自動割り当てに失敗しました$/).map((el) => el.textContent)).toEqual([
    'タスク [部品運搬] の自動割り当てに失敗しました',
    'タスク [空箱回収] の自動割り当てに失敗しました',
  ]);
});

test('FLEET-091 車両の記録を見始めると、初めは、すべての車両・3つの重さすべて・期間「直近24時間」で絞り込んでいる', async () => {
  render(<Logs />);

  expect(screen.getByDisplayValue('すべての車両')).toBeInTheDocument();
  expect([levelBox('お知らせ').checked, levelBox('警告').checked, levelBox('異常').checked]).toEqual([true, true, true]);
  expect(screen.getByDisplayValue('直近24時間')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('メッセージで検索')).toHaveValue('');

  // 運行管理システムには、車両・重さ・文字を指定せず、期間の始まりだけを24時間前にして問い合わせる
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toEqual({ from: new Date('2026-12-02T12:00:00+09:00').toISOString(), offset: 0, limit: 100 });
});

test('FLEET-093 端末の側で、重さを1つも選ばなければ、車両の記録を1件も示さず、書き出しもさせない', async () => {
  render(<Logs />);
  await waitFor(() => expect(messages()).toHaveLength(100));

  for (const label of ['お知らせ', '警告', '異常']) fireEvent.click(levelBox(label));

  expect(messages()).toEqual([]);
  expect(screen.getByText('条件に合う車両の記録はありません')).toBeInTheDocument();
  expect(screen.getByText('0件')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /CSV出力/ })).toBeDisabled();
});

test('FLEET-113 車両の記録は、一度に 100 件まで示し、続きに進める', async () => {
  render(<Logs />);

  // 新しい順に 1 件目から 100 件目まで
  await waitFor(() => expect(messages()).toHaveLength(100));
  expect(messages()).toEqual(Array.from({ length: 100 }, (_, i) => `記録 ${i + 1} 件目`));
  expect(screen.getByText('1〜100件目 / 全250件')).toBeInTheDocument();

  // 続きの 101〜200 件目に進める
  fireEvent.click(screen.getByRole('button', { name: '次へ ›' }));
  await waitFor(() => expect(screen.getByText('101〜200件目 / 全250件')).toBeInTheDocument());
  await waitFor(() => expect(messages()[0]).toBe('記録 101 件目'));
  expect(messages()).toEqual(Array.from({ length: 100 }, (_, i) => `記録 ${i + 101} 件目`));
  expect(requests[requests.length - 1]).toMatchObject({ offset: 100, limit: 100 });
});
