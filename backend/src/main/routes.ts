// main/routes.ts
import { Router } from 'express';
import { readFileSync } from 'fs';
import path from 'path';
import { auth } from './auth';
import { dispatch } from './dispatch';
import { fleetMonitoring } from './fleetMonitoring';
import { settings } from './settings';
import { map } from './map';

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

// 役割による許可（だれがどの操作を呼べるか）は、各コンテキストのルール（docs/architecture.md の 10章）。
// 今はここに並べ、auth の requireRole が「並べた役割に入っているか」だけを見る（ユースケースより前に 403 を返す）。
// 役割で中身が変わるルール（申請の一覧は管理者だけ全部、L3 は管理者でも承認が要る など）は、各コンテキストの domain・application にある
const { requireAuth, requireRole } = auth;
const users = auth.httpHandlers;

// 認証API（ログイン前に使うので、ここだけはトークン不要）
// 手動操縦中の利用者は、別の端末からログインできない（遠隔操作に問い合わせる。main/auth.ts）
router.post('/login', users.login);

// ↓ これより下のAPIはすべてログイン必須
router.use(requireAuth);

router.get('/me', users.me);
router.get('/version', (_req, res) => res.json(SERVER_INFO)); // サーバーの版・Node.js の版・起動した日時
router.put('/me/password', users.changeMyPassword); // 自分のパスワードの変更

// ユーザー管理API（ADMIN のみ）
router.get('/users', requireRole('ADMIN'), users.list);
router.post('/users', requireRole('ADMIN'), users.create);
router.patch('/users/:id', requireRole('ADMIN'), users.update);
router.delete('/users/:id', requireRole('ADMIN'), users.remove);

// 車両API（登録・編集・削除は ADMIN のみ）
const vehicles = fleetMonitoring.httpHandlers;
router.get('/vehicles', vehicles.list);
router.get('/vehicles/:id', vehicles.detail);
router.post('/vehicles', requireRole('ADMIN'), vehicles.create);
router.patch('/vehicles/:id', requireRole('ADMIN'), vehicles.update);
router.delete('/vehicles/:id', requireRole('ADMIN'), vehicles.remove);
router.post('/vehicles/:id/test-online', requireRole('ADMIN'), vehicles.testOnline); // 【仮】テスト用

// タスクAPI（読むのは全員、作成・割り当て・編集・中止は ADMIN と OPERATOR。VIEWER は見るだけ）
const canOperate = requireRole('ADMIN', 'OPERATOR');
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
const settingsApi = settings.httpHandlers;
// マーカーの位置（地図ごと）：見るのはだれでも、直すのは管理者だけ（spec/map/marker-editing.feature の MAP-071・072）
const markersApi = map.markerHttpHandlers;
router.get('/maps/:mapId/markers', markersApi.list);
router.post('/maps/:mapId/markers', requireRole('ADMIN'), markersApi.add);
router.put('/maps/:mapId/markers/:markerId', requireRole('ADMIN'), markersApi.update);
router.delete('/maps/:mapId/markers/:markerId', requireRole('ADMIN'), markersApi.remove);

// 地点（地図ごと）：見るのはだれでも、直すのは管理者だけ（spec/map/waypoint-editing.feature の MAP-051）
const waypointsApi = map.waypointHttpHandlers;
router.get('/maps/:mapId/waypoints', waypointsApi.list);
router.post('/maps/:mapId/waypoints', requireRole('ADMIN'), waypointsApi.add);
router.put('/maps/:mapId/waypoints/:name', requireRole('ADMIN'), waypointsApi.update);
router.delete('/maps/:mapId/waypoints/:name', requireRole('ADMIN'), waypointsApi.remove);

router.get('/settings', settingsApi.getSettings);
router.post('/settings/direct', requireRole('ADMIN'), settingsApi.direct);

// 設定変更の申請API（申請は ADMIN と OPERATOR、承認・変更は ADMIN）
router.get('/change-requests', settingsApi.list);
router.get('/change-requests/waiting-count', settingsApi.waitingCount);
router.get('/change-requests/open', settingsApi.open); // 処理中の申請の要約（全員。SETTINGS-082）
router.post('/change-requests', canOperate, settingsApi.submit);
router.post('/change-requests/:id/review', requireRole('ADMIN'), settingsApi.review);
router.post('/change-requests/:id/withdraw', canOperate, settingsApi.withdraw);
router.post('/change-requests/:id/apply', requireRole('ADMIN'), settingsApi.apply);

// 申請のお知らせAPI（全員。自分あてのものだけ）
router.get('/notices', settingsApi.notices);
router.post('/notices/read', settingsApi.readNotices);

export default router;
