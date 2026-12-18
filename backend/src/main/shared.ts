// main/shared.ts
// いくつかのコンテキストで分け合う出口（起動が1つだけ作る）
//   - 車両の記録の書き手（どのコンテキストも車両の記録を書く）
//   - やりかけの移動（車両の状態監視が定期報告から覚え、安全（解除）と運行管理（割り当て）が読む）
//   - 一時停止中か（車両の状態監視が定期報告から覚え、遠隔操作（現在地の設定）が読む）
import { prisma } from '../shared/config/database';
import { PrismaVehicleLogWriter } from '../shared/outbound/prismaVehicleLogWriter';
import { InMemoryPaused, InMemoryPendingMoves } from '../fleet-monitoring/outbound/inMemoryStores';

export const vehicleLogWriter = new PrismaVehicleLogWriter(prisma);
export const pendingMoves = new InMemoryPendingMoves();
export const pausedVehicles = new InMemoryPaused();
