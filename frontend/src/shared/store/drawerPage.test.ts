// 詳細（車両・タスク・記録）は、開いたページから別のページへ移ったら閉じる
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api } from '../api/api';
import { closeDrawerOnPageChange, nav, openTask, openVehicle, S } from './store';

// タスクの詳細を開くと、状態の変化を運行管理システムから読む。ここでは読まない（返事を待たせたままにする）
beforeEach(() => {
  vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
  S.drawer = null;
  window.location.hash = '';
});

describe('ページを移ったときの詳細（closeDrawerOnPageChange）', () => {
  test('タスクの画面で開いたタスクの詳細は、記録の画面へ移ると閉じる', () => {
    nav('/tasks');
    openTask('t1');
    nav('/logs');
    closeDrawerOnPageChange();
    expect(S.drawer).toBeNull();
  });

  test('同じページのままなら、閉じない', () => {
    nav('/tasks');
    openTask('t1');
    closeDrawerOnPageChange();
    expect(S.drawer).toMatchObject({ type: 'task', id: 't1' });
  });

  test('ページを移してから開いた詳細（通知から車両を開く）は、移った先で閉じない', () => {
    nav('/tasks');
    nav('/');
    openVehicle('AGV-01');
    closeDrawerOnPageChange();
    expect(S.drawer).toMatchObject({ type: 'vehicle', id: 'AGV-01' });
  });
});
