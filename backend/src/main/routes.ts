// main/routes.ts
import { Router } from 'express';
import { readFileSync } from 'fs';
import path from 'path';
import { Role } from '@prisma/client';
import { makeLogin } from '../auth/authController';
import { getSettings, getChangeRequests, createChangeRequest, reviewChangeRequest, withdrawChangeRequest, applyChangeRequest, directChange } from '../settings/changeRequestController';
import { getUsers, createUser, updateUser, deleteUser, getMe, changeMyPassword } from '../auth/userController';
import { requireAuth, requireRole } from '../auth/middleware/auth';
import { dispatch } from './dispatch';
import { fleetMonitoring } from './fleetMonitoring';
import { remoteOperation } from './remoteOperation';

const router = Router();

// サーバー（backend）の版。設定画面の「バージョン」に出す（src/main でも dist/main でも 2 つ上が backend）
const SERVER_INFO = (() => {
  let version = '不明';
  try {
    version = (JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf-8')) as { version: string }).version;
  } catch {
    /* 読めなければ「不明」 */
  }
  return { version, node: process.version, startedAt: new Date().toISOString() };
})();

// 認証API（ログイン前に使うので、ここだけはトークン不要）
// 手動操縦中の利用者は、別の端末からログインできない（遠隔操作に問い合わせる）
router.post('/login', makeLogin(remoteOperation.isUserDriving));

// ↓ これより下のAPIはすべてログイン必須
router.use(requireAuth);

router.get('/me', getMe);
router.get('/version', (_req, res) => res.json(SERVER_INFO)); // サーバーの版・Node.js の版・起動した日時
router.put('/me/password', changeMyPassword); // 自分のパスワードの変更

// ユーザー管理API（ADMIN のみ）
router.get('/users', requireRole(Role.ADMIN), getUsers);
router.post('/users', requireRole(Role.ADMIN), createUser);
router.patch('/users/:id', requireRole(Role.ADMIN), updateUser);
router.delete('/users/:id', requireRole(Role.ADMIN), deleteUser);

// 車両API（登録・編集・削除は ADMIN のみ）
const vehicles = fleetMonitoring.httpHandlers;
router.get('/vehicles', vehicles.list);
router.get('/vehicles/:id', vehicles.detail);
router.post('/vehicles', requireRole(Role.ADMIN), vehicles.create);
router.patch('/vehicles/:id', requireRole(Role.ADMIN), vehicles.update);
router.delete('/vehicles/:id', requireRole(Role.ADMIN), vehicles.remove);
router.post('/vehicles/:id/test-online', requireRole(Role.ADMIN), vehicles.testOnline); // 【仮】テスト用

// タスクAPI（読むのは全員、作成・割り当て・編集・中止は ADMIN と OPERATOR。VIEWER は見るだけ）
const canOperate = requireRole(Role.ADMIN, Role.OPERATOR);
const tasks = dispatch.taskHandlers;
router.get('/tasks', tasks.list);
router.post('/tasks', canOperate, tasks.create);
router.post('/tasks/assign', canOperate, tasks.assign);
router.get('/tasks/:id', tasks.detail);
router.delete('/tasks/:id', canOperate, dispatch.cancelTaskHandler); // 未割当・割当済は取り消し、実行中は中止（CANCEL_TASK）
router.patch('/tasks/:id', canOperate, tasks.update);
router.post('/tasks/:id/reissue', canOperate, tasks.reissue); // 失敗・取り消し済みと同じ中身の新しいタスクを作る

// 自動割り当て（ON/OFF は設定「自動割り当て」）。状態を見る・いますぐ1回走らせる
router.get('/dispatch/auto', dispatch.autoDispatchHandlers.status);
router.post('/dispatch/auto/run', canOperate, dispatch.autoDispatchHandlers.runNow);

// ログAPI
router.get('/logs', vehicles.logs);

// 設定API（読むのは全員。変更はサイン付きで、申請・承認を通すか、管理者が L1・L2 を直接変更する）
router.get('/settings', getSettings);
router.post('/settings/direct', requireRole(Role.ADMIN), directChange);

// 設定変更の申請API（申請は ADMIN と OPERATOR、承認・変更は ADMIN）
router.get('/change-requests', getChangeRequests);
router.post('/change-requests', canOperate, createChangeRequest);
router.post('/change-requests/:id/review', requireRole(Role.ADMIN), reviewChangeRequest);
router.post('/change-requests/:id/withdraw', canOperate, withdrawChangeRequest);
router.post('/change-requests/:id/apply', requireRole(Role.ADMIN), applyChangeRequest);

export default router;
