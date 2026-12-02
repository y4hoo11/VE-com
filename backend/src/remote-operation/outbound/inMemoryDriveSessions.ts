// remote-operation/outbound/inMemoryDriveSessions.ts
// 操縦中の人（DriveSessionStore）のメモリでの実装。再起動すると消える（docs/architecture.md の 11.1 の表）
import type { DriveSession } from '@ve-con/domain';
import type { DriveSessionStore } from '../application/ports';

export class InMemoryDriveSessions implements DriveSessionStore {
  private readonly sessions = new Map<string, DriveSession>();

  get(vehicleId: string) {
    return this.sessions.get(vehicleId);
  }
  set(session: DriveSession) {
    this.sessions.set(session.vehicleId, session);
  }
  delete(vehicleId: string) {
    this.sessions.delete(vehicleId);
  }
  all() {
    return [...this.sessions.values()];
  }
}
