import { CHANGE_REQUEST_PLEDGES } from '@ve-con/domain';
import { describe, expect, test } from 'vitest';
import { CHANGE_PLEDGES } from './data';

// 画面は domain を読み込まず、誓約の文を写して持っている（docs/architecture.md の 12.1）。
// 1文字でもずれると、3項目すべてに同意しても運行管理システムが断り、L3 の申請が出せなくなる
describe('SETTINGS-071: 画面が出す誓約の文は、運行管理システムが確かめる文と同じ', () => {
  test('3項目が同じ順で、1文字も違わない', () => {
    expect(CHANGE_PLEDGES).toEqual([...CHANGE_REQUEST_PLEDGES]);
  });
});
