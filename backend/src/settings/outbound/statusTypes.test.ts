// settings/outbound/statusTypes.test.ts（npm test -w backend）
// 申請の状態・回答の名前は、TypeScript の中では domain（@ve-con/domain）を正とし、Prisma の enum と一致することをここで確かめる（docs/architecture.md の 12.2）。
// 設定項目ごとの DB のキーが、項目の一覧と1対1になっていることも確かめる
import { expect, test } from 'vitest';
import { ChangeRequestStatus as PrismaStatus, ReviewDecision as PrismaDecision } from '@prisma/client';
import { ChangeRequestStatus, ReviewDecision, SETTING_KEYS } from '@ve-con/domain';
import { SETTING_DB_KEYS } from './prismaSettings';

test('申請の状態の名前は、domain と Prisma の enum で同じ', () => {
  expect(Object.values(ChangeRequestStatus).sort()).toEqual(Object.values(PrismaStatus).sort());
});

test('承認・不承認の名前は、domain と Prisma の enum で同じ', () => {
  expect(Object.values(ReviewDecision).sort()).toEqual(Object.values(PrismaDecision).sort());
});

test('設定項目ごとの DB のキーは、項目の一覧と同じ数で、重ならない', () => {
  expect(Object.keys(SETTING_DB_KEYS).sort()).toEqual([...SETTING_KEYS].sort());
  expect(new Set(Object.values(SETTING_DB_KEYS)).size).toBe(SETTING_KEYS.length);
});
