// frontend のテストの準備（vitest.config.ts の setupFiles）。画面の部品は Testing Library で描いて確かめる
// toBeInTheDocument などの確かめ方を足す
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// テストごとに、描いた部品を片付ける
afterEach(() => cleanup());
