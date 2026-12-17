// dispatch/lifecycle.test.ts（npm test -w @ve-con/domain）
// 作成・編集・状態の手動の変更・再発行・車両からの進捗のルール
import { expect, test } from 'vitest';
import { TaskStatus } from './task.js';
import { VehicleStatus, shouldReturnToIdle } from './vehicle.js';
import { decideNewTask, decideProgress, decideReissue, decideTaskEdit, isReportableProgressStatus, isTaskPhase, normalizePriority, statusStamps } from './lifecycle.js';

const NOW = new Date('2026-12-02T10:00:00Z');
const EARLIER = new Date('2026-12-02T09:00:00Z');
const ALL = Object.values(TaskStatus);

test('優先度は 1〜5 の整数に丸め、数でなければ 3', () => {
  expect([normalizePriority(0), normalizePriority(1), normalizePriority(3.9), normalizePriority(5), normalizePriority(9)]).toEqual([1, 1, 3, 5, 5]);
  expect(normalizePriority(-2)).toBe(1);
  expect(normalizePriority(Number.NaN)).toBe(3);
});

test('DISPATCH-070 実行中に移るとき、始めた日時が無ければ今の時刻を入れる', () => {
  expect(statusStamps({ startedAt: null }, TaskStatus.IN_PROGRESS, NOW)).toEqual({ startedAt: NOW });
  expect(statusStamps({ startedAt: EARLIER }, TaskStatus.IN_PROGRESS, NOW)).toEqual({});
});

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-071 %s に移るとき、終わった日時を入れる', (to) => {
  expect(statusStamps({ startedAt: EARLIER }, to, NOW)).toEqual({ completedAt: NOW });
});

test.each([TaskStatus.PENDING, TaskStatus.ASSIGNED])('DISPATCH-078 %s に移るときは、日時を入れない', (to) => {
  expect(statusStamps({ startedAt: null }, to, NOW)).toEqual({});
});

test.each([
  [TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS],
  [TaskStatus.ASSIGNED, TaskStatus.FAILED],
  [TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED],
  [TaskStatus.IN_PROGRESS, TaskStatus.FAILED],
])('DISPATCH-101・103・104 %s から %s には手で変えられる', (from, to) => {
  expect(decideTaskEdit(from, { contentChange: false, nextStatus: to })).toEqual({ kind: 'accept', statusTo: to });
});

test('DISPATCH-100・102 決められた行き先以外には、手で変えられない', () => {
  const allowed = new Set(['ASSIGNED>IN_PROGRESS', 'ASSIGNED>FAILED', 'IN_PROGRESS>COMPLETED', 'IN_PROGRESS>FAILED']);
  for (const from of ALL) {
    for (const to of ALL) {
      if (from === to || allowed.has(`${from}>${to}`)) continue;
      expect(decideTaskEdit(from, { contentChange: false, nextStatus: to })).toEqual({ kind: 'reject', code: 'BAD_TRANSITION', from, to });
    }
  }
});

test('今と同じ状態を指定したときは、状態を変えない', () => {
  for (const s of ALL) expect(decideTaskEdit(s, { contentChange: false, nextStatus: s })).toEqual({ kind: 'accept', statusTo: null });
  expect(decideTaskEdit(TaskStatus.PENDING, { contentChange: true })).toEqual({ kind: 'accept', statusTo: null });
});

test.each(ALL.filter((s) => s !== TaskStatus.PENDING))('DISPATCH-111 %s のタスクの内容は変えられない（状態の遷移より先に断る）', (status) => {
  expect(decideTaskEdit(status, { contentChange: true })).toEqual({ kind: 'reject', code: 'TASK_NOT_EDITABLE' });
  expect(decideTaskEdit(status, { contentChange: true, nextStatus: TaskStatus.FAILED })).toEqual({ kind: 'reject', code: 'TASK_NOT_EDITABLE' });
});

test('DISPATCH-110 割り当て待ちのタスクは内容を変えられる。状態も一緒に変えるなら、遷移の判断をする', () => {
  expect(decideTaskEdit(TaskStatus.PENDING, { contentChange: true, nextStatus: TaskStatus.PENDING })).toEqual({ kind: 'accept', statusTo: null });
  expect(decideTaskEdit(TaskStatus.PENDING, { contentChange: true, nextStatus: TaskStatus.IN_PROGRESS })).toEqual({
    kind: 'reject',
    code: 'BAD_TRANSITION',
    from: TaskStatus.PENDING,
    to: TaskStatus.IN_PROGRESS,
  });
});

test('DISPATCH-103・104 手で終わらせたら、取り消しと同じく、ほかに受け持ちが無く作業中の車両だけを待機中に戻す', () => {
  expect(shouldReturnToIdle(VehicleStatus.RUNNING, 0)).toBe(true);
  expect(shouldReturnToIdle(VehicleStatus.RUNNING, 1)).toBe(false);
  expect(shouldReturnToIdle(VehicleStatus.ERROR, 0)).toBe(false);
  expect(shouldReturnToIdle(VehicleStatus.OFFLINE, 0)).toBe(false);
});

test.each([TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-120 %s のタスクは再発行できる', (status) => {
  expect(decideReissue(status, false)).toEqual({ kind: 'accept' });
});

test.each([TaskStatus.PENDING, TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED])('DISPATCH-121 %s のタスクは再発行できない', (status) => {
  expect(decideReissue(status, false)).toEqual({ kind: 'reject', code: 'TASK_NOT_REISSUABLE' });
  expect(decideReissue(status, true)).toEqual({ kind: 'reject', code: 'TASK_NOT_REISSUABLE' });
});

test('DISPATCH-124 再発行したことのあるタスクは、もう一度は再発行できない', () => {
  expect(decideReissue(TaskStatus.FAILED, true)).toEqual({ kind: 'reject', code: 'ALREADY_REISSUED' });
});

test('DISPATCH-076 担当でない車両から届いた進捗は無視する', () => {
  expect(decideProgress({ status: TaskStatus.IN_PROGRESS, assignedVehicleId: 'A' }, 'B')).toEqual({ kind: 'ignore', code: 'NOT_ASSIGNED_TO_VEHICLE' });
  expect(decideProgress({ status: TaskStatus.PENDING, assignedVehicleId: null }, 'B')).toEqual({ kind: 'ignore', code: 'NOT_ASSIGNED_TO_VEHICLE' });
});

test.each([TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED])('DISPATCH-045 %s のタスクには、遅れて届いた進捗を書かない', (status) => {
  expect(decideProgress({ status, assignedVehicleId: 'A' }, 'A')).toEqual({ kind: 'ignore', code: 'TASK_FINISHED' });
});

test.each([TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS])('DISPATCH-070 %s のタスクには、担当の車両からの進捗を受け付ける', (status) => {
  expect(decideProgress({ status, assignedVehicleId: 'A' }, 'A')).toEqual({ kind: 'accept' });
});

test('段階は TO_START・LOADING・TO_TARGET・UNLOADING だけ', () => {
  expect(['TO_START', 'LOADING', 'TO_TARGET', 'UNLOADING'].every(isTaskPhase)).toBe(true);
  expect([null, 3, 'DOCKING', ''].some(isTaskPhase)).toBe(false);
});

const DEMO_MAP = { mapId: 'demo_map', has: (name: string) => ['Dock-A', 'Dock-B', 'Station-1'].includes(name) };
const newTask = (t: Partial<{ title: string; startLocation: string | null; targetLocation: string | null }>) =>
  decideNewTask({ title: '部品運搬', startLocation: 'Dock-A', targetLocation: 'Dock-B', ...t }, DEMO_MAP);

test('DISPATCH-173 タイトルの前後の空白を取って作り、空白だけなら断る', () => {
  expect(newTask({ title: '  部品運搬  ' })).toEqual({ kind: 'accept', title: '部品運搬' });
  expect(newTask({ title: '   ' })).toEqual({ kind: 'reject', code: 'TITLE_BLANK' });
});

test('DISPATCH-133 タイトルは前後の空白を取って 50 文字までなら作り、51 文字以上なら断る', () => {
  expect(newTask({ title: 'あ'.repeat(50) })).toEqual({ kind: 'accept', title: 'あ'.repeat(50) });
  expect(newTask({ title: `  ${'あ'.repeat(50)}  ` })).toEqual({ kind: 'accept', title: 'あ'.repeat(50) });
  expect(newTask({ title: 'あ'.repeat(51) })).toEqual({ kind: 'reject', code: 'TITLE_TOO_LONG' });
});

test('DISPATCH-135 使用する地図に無い出発地・目的地なら断る', () => {
  expect(newTask({ startLocation: 'Dock-Z' })).toEqual({ kind: 'reject', code: 'START_NOT_ON_MAP', location: 'Dock-Z', mapId: 'demo_map' });
  expect(newTask({ targetLocation: 'Dock-Z' })).toEqual({ kind: 'reject', code: 'TARGET_NOT_ON_MAP', location: 'Dock-Z', mapId: 'demo_map' });
});

test('DISPATCH-175 出発地と目的地が同じなら、地図に無い地点でも先に「同じ」で断る（端末の側と同じ順）', () => {
  expect(newTask({ targetLocation: 'Dock-A' })).toEqual({ kind: 'reject', code: 'SAME_START_AND_TARGET' });
  expect(newTask({ startLocation: 'Dock-Z', targetLocation: 'Dock-Z' })).toEqual({ kind: 'reject', code: 'SAME_START_AND_TARGET' });
});

test('地点を指定しないタスクは、今どおり作る（割り当てのときに待ちの理由を付ける）', () => {
  expect(newTask({ startLocation: null })).toEqual({ kind: 'accept', title: '部品運搬' });
  expect(newTask({ startLocation: null, targetLocation: null })).toEqual({ kind: 'accept', title: '部品運搬' });
  // 空の文字も、指定していないのと同じ
  expect(newTask({ startLocation: '', targetLocation: '' })).toEqual({ kind: 'accept', title: '部品運搬' });
  expect(newTask({ startLocation: '' })).toEqual({ kind: 'accept', title: '部品運搬' });
});

test('DISPATCH-078 車両が進捗として知らせてよいのは、実行中・完了・失敗・中止だけ', () => {
  expect(ALL.filter(isReportableProgressStatus)).toEqual([TaskStatus.IN_PROGRESS, TaskStatus.COMPLETED, TaskStatus.CANCELLED, TaskStatus.FAILED]);
  for (const v of [undefined, null, '', 'PAUSED', 'in_progress', 1]) expect(isReportableProgressStatus(v)).toBe(false);
});
