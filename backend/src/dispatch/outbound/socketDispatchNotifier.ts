// dispatch/outbound/socketDispatchNotifier.ts
// 運行管理のドメインイベントを、画面への知らせ（Socket.IO）に直す。
// VehicleFreed・TaskCreated など（自動割り当てのやり直し）は画面には送らない。main/dispatch.ts が自動割り当ての見回りにつなぐ
import type { VehicleStatus } from '@prisma/client';
import type { TaskProgressPayload } from '../../shared/types';
import type { DispatchEvent } from '../application/events';

/** 画面へ送る口（main/dispatch.ts が shared/socketServer.ts の broadcast で作る） */
export interface ScreenBroadcaster {
  broadcastTasksChanged(): void;
  broadcastVehicleUpdate(update: { id: string; status: VehicleStatus; emergencyReason?: string | null }): void;
  broadcastTaskProgress(payload: TaskProgressPayload): void;
}

export class SocketDispatchNotifier {
  constructor(private readonly screen: ScreenBroadcaster) {}

  notify(event: DispatchEvent) {
    switch (event.type) {
      case 'TasksChanged':
        this.screen.broadcastTasksChanged();
        return;
      case 'VehicleStatusChanged':
        // 緊急停止の理由を消すときだけ emergencyReason: null を付ける（付けないと、画面は今の理由をそのまま残す）
        this.screen.broadcastVehicleUpdate(
          event.emergencyReasonCleared ? { id: event.vehicleId, status: event.status, emergencyReason: null } : { id: event.vehicleId, status: event.status },
        );
        return;
      case 'TaskProgressReported': {
        // 進捗バー用。DB に書く前に毎回送る
        const { taskId, vehicleId, status, phase, progress, message } = event;
        this.screen.broadcastTaskProgress({ taskId, vehicleId, status, phase, progress, message });
        return;
      }
      case 'VehicleFreed':
      case 'TaskCreated':
      case 'TaskReissued':
      case 'TaskUpdated':
      case 'TaskFinishedByVehicle':
      case 'TaskReturnedToPending':
        return;
    }
  }
}
