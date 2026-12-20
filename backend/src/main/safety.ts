// main/safety.ts
// 安全（safety）を組み立てる（DI）。出口の実装をポートに差し、ユースケースと入口を作る。業務のルールは書かない（docs/architecture.md の 11・12章）
import { prisma } from '../shared/config/database';
import { mqttClient } from '../shared/config/mqtt';
import { systemClock } from '../shared/outbound/systemClock';
import { log as safetyLog } from '../safety/log';
import type { SafetyEvent } from '../safety/application/events';
import { makeEmergencyLatch } from '../safety/application/emergencyLatch';
import { makeReportEmergency } from '../safety/application/reportEmergency';
import { makeRequestEmergencyStop } from '../safety/application/requestEmergencyStop';
import { makeReleaseEmergency } from '../safety/application/releaseEmergency';
import { makeEstopRetry } from '../safety/application/estopRetry';
import { PrismaEmergencyHistory, PrismaSafetyVehicles } from '../safety/outbound/prismaSafety';
import { MqttSafetyCommands } from '../safety/outbound/mqttSafetyCommands';
import { InMemoryEmergencyCauses } from '../safety/outbound/inMemoryEmergencyCauses';
import { SafetyVehicleLogWriter } from '../safety/outbound/safetyVehicleLog';
import { notifySafetyEvent, undeliveredPayload } from '../safety/outbound/socketSafetyNotifier';
import { EstopRetryWatcher } from '../safety/inbound/estopRetryWatcher';
import { makeEmergencyReceiver } from '../safety/inbound/emergencyReceiver';
import { makeSafetySocketHandlers } from '../safety/inbound/socketHandlers';
import { makeEventBus } from './eventBus';
import { pendingMoves, vehicleLogWriter } from './shared';

function createSafety() {
  // ---- 出口 ----
  const vehicles = new PrismaSafetyVehicles(prisma);
  const commands = new MqttSafetyCommands(mqttClient);
  const vehicleLog = new SafetyVehicleLogWriter(vehicleLogWriter);
  const latch = makeEmergencyLatch({ store: new InMemoryEmergencyCauses(), history: new PrismaEmergencyHistory(prisma), clock: systemClock });

  // ---- イベント：画面に知らせる（＋ main/remoteOperation.ts が、Web からの緊急停止で手動操縦を止める） ----
  const events = makeEventBus<SafetyEvent>();
  events.subscribe(notifySafetyEvent);

  // ---- ユースケース ----
  // 緊急停止の命令を、車両が異常停止中になるまで送り直す（FLEET-036・037）
  const retry = makeEstopRetry({ commands, vehicles, vehicleLog, events, clock: systemClock, logger: safetyLog });
  const reportEmergency = makeReportEmergency({ latch, vehicles, vehicleLog, events, logger: safetyLog, retry });
  const emergencyStop = makeRequestEmergencyStop({ latch, vehicles, commands, vehicleLog, events, retry });
  const release = makeReleaseEmergency({ latch, vehicles, commands, pendingMoves: { pendingMove: (id) => pendingMoves.get(id) }, vehicleLog, events });

  return {
    /** ほかのコンテキストが使う問い合わせ口（ラッチがあるか・立て直しの操作を許すか・原因を忘れる） */
    latch,
    events,
    /** 画面から受ける命令（main/server.ts が Socket.IO につなぐ） */
    socketHandlers: makeSafetySocketHandlers({ emergencyStop, release, undelivered: () => undeliveredPayload(retry.undelivered()) }),
    /** ほかのコンテキストが緊急停止をかける口（画面から押すのと同じ。運行管理が、割り当て待ちに戻したタスクを進める車両を止める：DISPATCH-028） */
    emergencyStop,
    /** 車両からの緊急停止（main/server.ts が MQTT の agv/{id}/emergency につなぐ） */
    emergencyReceiver: makeEmergencyReceiver(reportEmergency),
    /**
     * 車両が定期報告で異常停止中を知らせた（車両の状態監視が呼ぶ）。緊急停止を送り直していたら、届いたのでやめる（FLEET-037）。
     * 待たない（定期報告の受け取りを止めない）。失敗は開発者向けの記録に残す
     */
    stoppedReported: (vehicleId: string) => {
      retry.stopped(vehicleId).catch((err) => safetyLog.error({ event: 'ESTOP_RETRY_CHECK_FAILED', msg: '緊急停止が届いたあとの記録・知らせが失敗した', vehicleId, err }));
    },
    /** 緊急停止の送り直しの見回り（main/server.ts が始め、止める） */
    estopRetryWatcher: new EstopRetryWatcher(retry),
  };
}

export const safety = createSafety();
