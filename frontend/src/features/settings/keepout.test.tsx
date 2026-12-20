// spec/settings/change-requests.feature の SETTINGS-113・114（立入禁止エリア）のうち、端末の側（画面）が決めること。
// 地図の上をドラッグして四角を描くと数値が入り、数値を直せば四角も動く。今あるエリアは地図の上で押して消す。足すだけなら L2、消すものがあれば L3（2026-12-19 に決めた）。
// 運行管理システムが危険度を決め、断ることは、backend/test/scenarios/settings/change-requests.test.ts が確かめる
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from '../../shared/api/api';
import { mapApi } from '../../shared/store/map';
import { S } from '../../shared/store/store';
import { ModalHost } from '../../app/Modals';
import { Settings } from './Settings';

const AREA_2_4 = { x1: 2, y1: 0, x2: 4, y2: 1 };
const keepoutOf = (...rects: { x1: number; y1: number; x2: number; y2: number }[]) => JSON.stringify({ warehouse_a: rects });

beforeEach(() => {
  vi.useFakeTimers();
  // 使用する地図は warehouse_a で、立入禁止エリア（x 2〜4・y 0〜1）がある
  S.values.map = 'warehouse_a';
  S.values.keepout = keepoutOf(AREA_2_4);
  // jsdom は SVG の画面の位置を計算しないので、画面の位置 = SVG の座標（1m = 100）として扱う
  Object.assign(SVGSVGElement.prototype, {
    getScreenCTM: () => ({ inverse: () => ({}) }),
    createSVGPoint: () => ({ x: 0, y: 0, matrixTransform(this: { x: number; y: number }) { return { x: this.x, y: this.y }; } }),
  });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  S.values.map = 'demo_map';
  S.values.keepout = '未設定';
  Object.assign(S, { requests: [], openReqs: [], changes: {}, modal: null, toasts: [], user: { id: '', name: '', role: 'VIEWER' } });
});

const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings/:sub?/:rid?" element={<Settings />} />
      </Routes>
      <ModalHost />
    </MemoryRouter>,
  );

/** 地図の座標 [m] → 画面の位置（上の SVG の扱いに合わせる） */
function at(x: number, y: number) {
  const m = mapApi('warehouse_a').info;
  return { clientX: (x - m.originX) * 100, clientY: (m.originY + m.height - y) * 100, pointerId: 1 };
}

/** 地図の上を (x1, y1) から (x2, y2) までドラッグする */
function drag(from: [number, number], to: [number, number]) {
  const svg = screen.getByRole('img', { name: '地図 warehouse_a' });
  fireEvent.pointerDown(svg, at(...from));
  fireEvent.pointerMove(svg, at(...to));
  fireEvent.pointerUp(svg, at(...to));
}

const requestCard = () => screen.getByText('設定変更の申請').closest('section')!;

test('SETTINGS-114 オペレーターが地図の上をドラッグして四角を描くと、x・y の数値が欄に入り、数値を直せば四角も動き、足すだけの申請は L2（理由と効果）で送る', () => {
  S.user = { id: 'u-ope-a', name: 'ope_a', role: 'OPERATOR' };
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  open('/settings/request');
  fireEvent.change(screen.getByLabelText('変更する項目'), { target: { value: 'keepout' } });

  // x 5〜6・y 0〜1 をドラッグで描く（向きは逆でもよい）
  drag([6, 0], [5, 1]);

  expect(screen.getByLabelText('足す四角1のx の始まり')).toHaveValue(5);
  expect(screen.getByLabelText('足す四角1のx の終わり')).toHaveValue(6);
  expect(screen.getByLabelText('足す四角1のy の始まり')).toHaveValue(0);
  expect(screen.getByLabelText('足す四角1のy の終わり')).toHaveValue(1);
  // 足すだけなので L2：効果は要るが、安全のルール案と誓約は要らない
  expect(within(requestCard()).getByText('危険度 L2（中）')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('変更によって見込める効果を書いてください')).toBeInTheDocument();
  expect(screen.queryByPlaceholderText('変更後に守る安全ルールを書いてください')).not.toBeInTheDocument();

  // 数値を直すと、地図の上の四角も動く（x 5〜7 で幅 2m = 200）
  fireEvent.change(screen.getByLabelText('足す四角1のx の終わり'), { target: { value: '7' } });
  const svg = screen.getByRole('img', { name: '地図 warehouse_a' });
  expect([...svg.querySelectorAll('rect')].some((r) => r.getAttribute('width') === '200')).toBe(true);

  fireEvent.change(screen.getByPlaceholderText('変更が必要になった理由を書いてください'), { target: { value: '通路の工事' } });
  fireEvent.change(screen.getByPlaceholderText('変更によって見込める効果を書いてください'), { target: { value: '工事の場所に車両が入らない' } });
  fireEvent.click(screen.getByRole('button', { name: '申請する' }));

  expect(post).toHaveBeenCalledWith('/change-requests', {
    key: 'keepout',
    value: keepoutOf(AREA_2_4, { x1: 5, y1: 0, x2: 7, y2: 1 }),
    reason: '通路の工事',
    effect: '工事の場所に車両が入らない',
    safetyRule: '',
    pledges: [],
  });
});

test('SETTINGS-114 今あるエリアを地図の上で押して消すと、足すのと混ざっていても L3 になり、安全のルール案と誓約が無ければ送らない', () => {
  S.user = { id: 'u-ope-a', name: 'ope_a', role: 'OPERATOR' };
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  open('/settings/request');
  fireEvent.change(screen.getByLabelText('変更する項目'), { target: { value: 'keepout' } });

  drag([5, 0], [6, 1]);
  fireEvent.click(screen.getByRole('button', { name: '立入禁止エリア x 2〜4・y 0〜1' }));

  expect(screen.getByRole('button', { name: '立入禁止エリア x 2〜4・y 0〜1' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/warehouse_a：x 2〜4・y 0〜1/)).toBeInTheDocument();
  expect(within(requestCard()).getByText('危険度 L3（高）')).toBeInTheDocument();
  expect(within(screen.getByText('承認のルール').closest('section')!).getByText('申請者以外の管理者 2 人')).toBeInTheDocument();

  fireEvent.change(screen.getByPlaceholderText('変更が必要になった理由を書いてください'), { target: { value: '工事の場所が変わった' } });
  fireEvent.change(screen.getByPlaceholderText('変更によって見込める効果を書いてください'), { target: { value: '新しい工事の場所に入らない' } });
  fireEvent.click(screen.getByRole('button', { name: '申請する' }));

  expect(S.toasts.map((t) => t.msg)).toEqual(['安全に関するルール案を入力してください']);
  expect(post).not.toHaveBeenCalled();

  // もう一度押すと、消すのをやめて L2 に戻る
  fireEvent.click(screen.getByRole('button', { name: '立入禁止エリア x 2〜4・y 0〜1' }));
  expect(within(requestCard()).getByText('危険度 L2（中）')).toBeInTheDocument();
});

test('SETTINGS-113 管理者は、立入禁止エリアを足すならサインして直接変えられ、消そうとしたら運行管理システムと同じ文で止める', () => {
  S.user = { id: 'u-kanri-a', name: 'kanri_a', role: 'ADMIN' };
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
  // 一覧の「立入禁止エリアの追加・削除」に、申請なしで変えるボタンがある
  const list = open('/settings/approvals');
  const row = screen.getByText('立入禁止エリアの追加・削除').closest('tr')!;
  expect(within(row).getByRole('button', { name: '変更' })).toBeInTheDocument();
  list.unmount();
  open('/settings/approvals/direct-keepout');

  fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: 'pass' } });

  // 消そうとすると、断る文を出し、変えられない
  fireEvent.click(screen.getByRole('button', { name: '立入禁止エリア x 2〜4・y 0〜1' }));
  expect(screen.getByText('L3 の項目は、管理者でも申請と2人の承認が必要です')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'サインして変更する' })).toBeDisabled();

  // 消すのをやめて、x 5〜6・y 0〜1 を足す
  fireEvent.click(screen.getByRole('button', { name: '立入禁止エリア x 2〜4・y 0〜1' }));
  drag([5, 0], [6, 1]);
  fireEvent.change(screen.getByPlaceholderText('例：繁忙期のため'), { target: { value: '通路の工事' } });
  expect(screen.queryByText('L3 の項目は、管理者でも申請と2人の承認が必要です')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'サインして変更する' }));

  expect(post).toHaveBeenCalledWith('/settings/direct', { key: 'keepout', value: keepoutOf(AREA_2_4, { x1: 5, y1: 0, x2: 6, y2: 1 }), reason: '通路の工事', signature: 'pass' });
});
