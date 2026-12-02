// 画面の部品のテストの見本（Testing Library）。利用者に見えるもの（役割・文字）で探して確かめる
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Card } from './ui';

test('カードは見出しと中身を出す', () => {
  render(
    <Card title="車両の一覧" right={<button type="button">更新</button>}>
      <p>車両A</p>
    </Card>,
  );

  expect(screen.getByText('車両の一覧')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '更新' })).toBeInTheDocument();
  expect(screen.getByText('車両A')).toBeInTheDocument();
});

test('見出しが無いカードは、見出しの帯を出さない', () => {
  const { container } = render(
    <Card>
      <p>中身だけ</p>
    </Card>,
  );

  expect(screen.getByText('中身だけ')).toBeInTheDocument();
  expect(container.querySelector('section')?.children).toHaveLength(1);
});
