// auth/outbound/roles.test.ts（npm test -w backend）
// 役割の名前は、application の ROLES と Prisma の enum Role で同じことを確かめる
import { expect, test } from 'vitest';
import { Role as PrismaRole } from '@prisma/client';
import { ROLES } from '../application/userInput';

test('役割の名前は、application と Prisma の enum で同じ', () => {
  expect([...ROLES].sort()).toEqual(Object.values(PrismaRole).sort());
});
