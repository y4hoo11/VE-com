// safety/outbound/inMemoryEmergencyCauses.ts
// 覚えている異常の原因（EmergencyCauseStore）のメモリでの実装。再起動すると消える（記録から一部を読み直す。docs/architecture.md の 11.1 の表）
import type { EmergencyCauseStore } from '../application/ports';

export class InMemoryEmergencyCauses implements EmergencyCauseStore {
  private readonly causes = new Map<string, ReadonlySet<string>>();

  get(vehicleId: string) {
    return this.causes.get(vehicleId);
  }
  set(vehicleId: string, causes: ReadonlySet<string>) {
    this.causes.set(vehicleId, causes);
  }
  delete(vehicleId: string) {
    this.causes.delete(vehicleId);
  }
}
