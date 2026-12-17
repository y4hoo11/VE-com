// main/settings.ts
// 設定と承認（settings）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）。
// 設定の値を読む口（queries）は、ほかのコンテキスト（運行管理・地図）の組み立てに関数で渡す。
// サイン（自分のパスワード）の照らし合わせは、認証の組み立て（main/auth.ts）から関数で受け取る（設定から認証を import しない）
import { prisma } from '../shared/config/database';
import { socketServer } from '../shared/socketServer';
import { PrismaUnitOfWork } from '../shared/outbound/prismaUnitOfWork';
import { systemClock } from '../shared/outbound/systemClock';
import type { SettingsEvent } from '../settings/application/events';
import { makeSettingsQueries } from '../settings/application/settingsQueries';
import { makeSubmitChangeRequest } from '../settings/application/submitChangeRequest';
import { makeReviewChangeRequest } from '../settings/application/reviewChangeRequest';
import { makeWithdrawChangeRequest } from '../settings/application/withdrawChangeRequest';
import { makeApplyChangeRequest } from '../settings/application/applyChangeRequest';
import { makeChangeSettingDirectly } from '../settings/application/changeSettingDirectly';
import { PrismaApprovers, PrismaChangeRequests, PrismaRecipients, PrismaSettingNotices, PrismaSettingsStore, settingsRepositories } from '../settings/outbound/prismaSettings';
import { makeNoticeQueries } from '../settings/application/notices';
import { makeSocketSettingsNotifier } from '../settings/outbound/socketSettingsNotifier';
import { makeSettingsHttpHandlers } from '../settings/inbound/httpHandlers';
import { makeEventBus } from './eventBus';
import { auth } from './auth';
import type { KnownMaps, Signatures } from '../settings/application/ports';
import { DEFAULT_MAPS_DIR } from '../map/outbound/fileMapGrids';
import { FileMapCatalog } from '../map/outbound/fileMapCatalog';
import { mqttClient } from '../shared/config/mqtt';
import { log as settingsLog } from '../settings/log';
import { makeDistributeDrivingLimits } from '../settings/application/distributeDrivingLimits';
import { MqttDrivingLimitsPublisher } from '../settings/outbound/mqttDrivingLimitsPublisher';
import { startDrivingLimitsPublishing } from '../settings/inbound/drivingLimitsPublishing';

function createSettings() {
  // ---- 出口 ----
  const uow = new PrismaUnitOfWork(prisma, settingsRepositories);
  const store = new PrismaSettingsStore(prisma);
  const requests = new PrismaChangeRequests(prisma);
  const approvers = new PrismaApprovers(prisma);
  const recipients = new PrismaRecipients(prisma);
  const notices = new PrismaSettingNotices(prisma);
  const signatures: Signatures = { matches: (userId, password) => auth.checkPassword(userId, password) };
  const clock = systemClock;
  // 「使用する地図」にできるのは、画面で示せる地図だけ（地図のファイルがそろっているもの。SETTINGS-119）
  const maps: KnownMaps = new FileMapCatalog(process.env.MAPS_DIR || DEFAULT_MAPS_DIR);

  // ---- イベント：画面に知らせる（＋ main/map.ts が地図を配り、main/dispatch.ts が自動割り当てをやり直す） ----
  const events = makeEventBus<SettingsEvent>();
  events.subscribe(
    makeSocketSettingsNotifier(
      (event, payload) => socketServer.broadcast(event, payload),
      (userIds, event, payload) => socketServer.sendTo(userIds, event, payload),
    ),
  );

  // ---- ユースケース ----
  const queries = makeSettingsQueries({ store, requests });
  // 認証が、ログインのたびに「ログインが有効な時間」を読む（SETTINGS-104）
  auth.useLoginHours(() => queries.loginHours());

  // 最高速度・障害物の距離が変わったら、全車両に送る（SETTINGS-064・108）
  const drivingLimits = makeDistributeDrivingLimits({ store, publisher: new MqttDrivingLimitsPublisher(mqttClient), logger: settingsLog });
  events.subscribe((e) => {
    if (e.type === 'SettingsChanged') drivingLimits.publishIfChanged(e.key, e.values);
  });

  return {
    events,
    /** MQTT につながるたびに、最高速度・障害物の距離を送る（main/server.ts が、MQTT の購読のあとに呼ぶ） */
    startPublishing: () => startDrivingLimitsPublishing(mqttClient, drivingLimits),
    /** 設定の値を読む口（ほかのコンテキストの問い合わせ口） */
    queries,
    httpHandlers: makeSettingsHttpHandlers({
      queries,
      notices: makeNoticeQueries({ notices, requests, clock }),
      submit: makeSubmitChangeRequest({ uow, maps, approvers, recipients, events, clock }),
      review: makeReviewChangeRequest({ uow, requests, events, clock }),
      withdraw: makeWithdrawChangeRequest({ uow, requests, events, clock }),
      apply: makeApplyChangeRequest({ uow, store, maps, requests, signatures, recipients, events, clock }),
      direct: makeChangeSettingDirectly({ uow, store, maps, signatures, recipients, events, clock }),
    }),
  };
}

export const settings = createSettings();
