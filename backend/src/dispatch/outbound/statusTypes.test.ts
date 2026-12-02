// dispatch/outbound/statusTypes.test.ts（npm test -w backend）
// 状態の名前は、TypeScript の中では domain（@ve-con/domain）を正とし、Prisma の enum と一致することをここで確かめる（docs/architecture.md の 12.2）
import { expect, test } from 'vitest';
import { TaskStatus as PrismaTaskStatus, VehicleStatus as PrismaVehicleStatus } from '@prisma/client';
import { TaskStatus, VehicleStatus } from '@ve-con/domain';

test('タスクの状態の名前は、domain と Prisma の enum で同じ', () => {
  expect(Object.values(TaskStatus).sort()).toEqual(Object.values(PrismaTaskStatus).sort());
});

test('車両の状態の名前は、domain と Prisma の enum で同じ', () => {
  expect(Object.values(VehicleStatus).sort()).toEqual(Object.values(PrismaVehicleStatus).sort());
});
