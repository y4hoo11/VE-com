// dispatch/task.test.ts（npm test -w @ve-con/domain）
// 取り消しの判断と、取り消したあとに車両を待機中に戻すかの判断
import { expect, test } from 'vitest';
import { TaskStatus, decideCancel } from './task.js';
import { VehicleStatus, shouldReturnToIdle } from './vehicle.js';

test('DISPATCH-030 割り当て待ちのタスクは、取り消す（車両には何も送らない）', () => {
  expect(decideCancel(TaskStatus.PENDING)).toEqual({ kind: 'cancel', to: TaskStatus.CANCELLED });
});

test.each([TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS])('DISPATCH-031 %s のタスクは、中止する', (status) => {
  expect(decideCancel(status)).toEqual({ kind: 'abort', to: TaskStatus.CANCELLED });
});

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-032 %s のタスクは、取り消せない', (status) => {
  expect(decideCancel(status)).toEqual({ kind: 'reject', code: 'TASK_ALREADY_FINISHED' });
});

test('DISPATCH-031 ほかのタスクを持たない車両は、待機中に戻す', () => {
  expect(shouldReturnToIdle(VehicleStatus.RUNNING, 0)).toBe(true);
  expect(shouldReturnToIdle(VehicleStatus.RUNNING, 1)).toBe(false);
});

test.each([VehicleStatus.ERROR, VehicleStatus.OFFLINE])('DISPATCH-033 車両が %s なら、状態を変えない', (status) => {
  expect(shouldReturnToIdle(status, 0)).toBe(false);
});
