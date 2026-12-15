// map/outbound/prismaWaypointStore.ts
// 地点を DB に読み書きする（WaypointStore の実装）。表は waypoint_maps（版の番号）・waypoints・waypoint_changes（変更の記録）
import { Prisma, type PrismaClient } from '@prisma/client';
import type { Waypoint } from '@ve-con/domain';
import type { WaypointBook, WaypointChangeInput, WaypointStore } from '../application/ports';

type Row = { name: string; x: number; y: number; thetaDeg: number; aliases: string[]; charger: boolean };

const toWaypoint = (r: Row): Waypoint => ({ name: r.name, x: r.x, y: r.y, thetaDeg: r.thetaDeg, aliases: r.aliases, charger: r.charger });
const toData = (w: Waypoint) => ({ x: w.x, y: w.y, thetaDeg: w.thetaDeg, aliases: w.aliases, charger: w.charger });
const toJson = (w: Waypoint | null) => (w ? (w as unknown as Prisma.InputJsonValue) : Prisma.JsonNull);
const INCLUDE = { waypoints: { orderBy: { seq: 'asc' as const } } };

export class PrismaWaypointStore implements WaypointStore {
  constructor(private readonly prisma: PrismaClient) {}

  async readAll(): Promise<WaypointBook[]> {
    const maps = await this.prisma.waypointMap.findMany({ include: INCLUDE, orderBy: { mapId: 'asc' } });
    return maps.map((m) => ({ mapId: m.mapId, revision: m.revision, waypoints: m.waypoints.map(toWaypoint) }));
  }

  async write(mapId: string, expectedRevision: number, change: WaypointChangeInput, imported: Waypoint[]): Promise<{ kind: 'done'; book: WaypointBook } | { kind: 'stale' }> {
    return this.prisma.$transaction(async (tx) => {
      // まだ DB に無い地図は、版 0 の行を作り、地点のファイルから写した地点を書いてから比べる（同時に作ろうとしても、どちらかが作るだけ）
      const created = await tx.waypointMap.createMany({ data: [{ mapId, revision: 0 }], skipDuplicates: true });
      if (created.count === 1 && imported.length > 0) {
        await tx.waypoint.createMany({ data: imported.map((w, seq) => ({ mapId, name: w.name, seq, ...toData(w) })) });
      }
      // 版がそのままのときだけ 1 増やす。この行のロックで、同じ地図の直しは1つずつ通る（MAP-057）
      const bumped = await tx.waypointMap.updateMany({ where: { mapId, revision: expectedRevision }, data: { revision: { increment: 1 } } });
      if (bumped.count === 0) return { kind: 'stale' as const };

      const { before, after } = change;
      const key = { mapId_name: { mapId, name: change.name } };
      if (change.action === 'ADD' && after) {
        const last = await tx.waypoint.aggregate({ where: { mapId }, _max: { seq: true } });
        await tx.waypoint.create({ data: { mapId, name: after.name, seq: (last._max.seq ?? -1) + 1, ...toData(after) } });
      } else if (change.action === 'UPDATE' && before && after) {
        // 名前も変えられるよう、主キーごと書き換える（並び順は変えない）
        await tx.waypoint.update({ where: key, data: { name: after.name, ...toData(after) } });
      } else if (change.action === 'DELETE') {
        await tx.waypoint.delete({ where: key });
      }
      await tx.waypointChange.create({
        data: {
          mapId,
          waypointName: change.name,
          action: change.action,
          before: toJson(before),
          after: toJson(after),
          changedByUserId: change.by.userId,
          changedByName: change.by.name,
        },
      });
      const map = await tx.waypointMap.findUniqueOrThrow({ where: { mapId }, include: INCLUDE });
      return { kind: 'done' as const, book: { mapId, revision: map.revision, waypoints: map.waypoints.map(toWaypoint) } };
    });
  }
}
