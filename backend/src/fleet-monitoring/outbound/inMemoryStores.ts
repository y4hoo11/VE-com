// fleet-monitoring/outbound/inMemoryStores.ts
// 車両の状態監視がメモリに持つもの（再起動すると消える。docs/architecture.md の 11.1 の表）
//   - やりかけの移動（PC1 の定期報告から覚える。緊急停止の解除と自動割り当てが読む）
//   - 【仮】テスト用に手でオンラインにした車両
import type { PendingMoveStore, TestOnlineStore } from '../application/ports';

export class InMemoryPendingMoves implements PendingMoveStore {
  private readonly moves = new Map<string, boolean>();

  set(vehicleId: string, pending: boolean) {
    this.moves.set(vehicleId, pending);
  }
  get(vehicleId: string) {
    return this.moves.get(vehicleId) ?? null;
  }
}

export class InMemoryTestOnline implements TestOnlineStore {
  private readonly ids = new Set<string>();

  set(vehicleId: string, on: boolean) {
    if (on) this.ids.add(vehicleId);
    else this.ids.delete(vehicleId);
  }
  list() {
    return [...this.ids];
  }
}
