// fleet-monitoring/outbound/inMemoryStores.ts
// 車両の状態監視がメモリに持つもの（再起動すると消える。docs/architecture.md の 11.1 の表）
//   - やりかけの移動（PC1 の定期報告から覚える。緊急停止の解除と自動割り当てが読む）
//   - 一時停止中か（PC1 の定期報告から覚える。遠隔操作が、タスクの途中の現在地の設定を送るかどうかに読む）
//   - 【仮】テスト用に手でオンラインにした車両
import type { PausedStore, PendingMoveStore, TestOnlineStore } from '../application/ports';

/** 車両ごとの はい・いいえ（まだ分からなければ null） */
class InMemoryVehicleFlags {
  private readonly flags = new Map<string, boolean>();

  set(vehicleId: string, on: boolean) {
    this.flags.set(vehicleId, on);
  }
  get(vehicleId: string) {
    return this.flags.get(vehicleId) ?? null;
  }
}

export class InMemoryPendingMoves extends InMemoryVehicleFlags implements PendingMoveStore {}

export class InMemoryPaused extends InMemoryVehicleFlags implements PausedStore {}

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
