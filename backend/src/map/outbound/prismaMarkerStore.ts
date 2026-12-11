// map/outbound/prismaMarkerStore.ts
// マーカーの位置を DB に読み書きする（MarkerStore の実装）。表は marker_maps（版の番号）・marker_positions・marker_changes（変更の記録）
import { Prisma, type PrismaClient } from '@prisma/client';
import type { MarkerMount, MarkerPosition } from '@ve-con/domain';
import type { MarkerBook, MarkerChangeInput, MarkerStore } from '../application/ports';

type Row = { markerId: number; mount: string; x: number; y: number; heightM: number | null; yawDeg: number };

const toMarker = (r: Row): MarkerPosition => ({ id: r.markerId, mount: r.mount as MarkerMount, x: r.x, y: r.y, heightM: r.heightM, yawDeg: r.yawDeg });
const toJson = (m: MarkerPosition | null) => (m ? (m as unknown as Prisma.InputJsonValue) : Prisma.JsonNull);

export class PrismaMarkerStore implements MarkerStore {
  constructor(private readonly prisma: PrismaClient) {}

  async read(mapId: string): Promise<MarkerBook> {
    const map = await this.prisma.markerMap.findUnique({ where: { mapId }, include: { markers: { orderBy: { markerId: 'asc' } } } });
    return { mapId, revision: map?.revision ?? 0, markers: (map?.markers ?? []).map(toMarker) };
  }

  async readAll(): Promise<MarkerBook[]> {
    const maps = await this.prisma.markerMap.findMany({ include: { markers: { orderBy: { markerId: 'asc' } } }, orderBy: { mapId: 'asc' } });
    return maps.map((m) => ({ mapId: m.mapId, revision: m.revision, markers: m.markers.map(toMarker) }));
  }

  async write(mapId: string, expectedRevision: number, change: MarkerChangeInput): Promise<{ kind: 'done'; book: MarkerBook } | { kind: 'stale' }> {
    return this.prisma.$transaction(async (tx) => {
      // まだ一度も直していない地図は、版 0 の行を作ってから比べる（同時に作ろうとしても、どちらかが作るだけ）
      await tx.markerMap.createMany({ data: [{ mapId, revision: 0 }], skipDuplicates: true });
      // 版がそのままのときだけ 1 増やす。この行のロックで、同じ地図の直しは1つずつ通る（MAP-074）
      const bumped = await tx.markerMap.updateMany({ where: { mapId, revision: expectedRevision }, data: { revision: { increment: 1 } } });
      if (bumped.count === 0) return { kind: 'stale' as const };

      const { after } = change;
      if (change.action === 'DELETE') {
        await tx.markerPosition.delete({ where: { mapId_markerId: { mapId, markerId: change.markerId } } });
      } else if (after) {
        const data = { mount: after.mount, x: after.x, y: after.y, heightM: after.heightM, yawDeg: after.yawDeg };
        await tx.markerPosition.upsert({
          where: { mapId_markerId: { mapId, markerId: after.id } },
          create: { mapId, markerId: after.id, ...data },
          update: data,
        });
      }
      await tx.markerChange.create({
        data: {
          mapId,
          markerId: change.markerId,
          action: change.action,
          before: toJson(change.before),
          after: toJson(change.after),
          changedByUserId: change.by.userId,
          changedByName: change.by.name,
        },
      });
      const map = await tx.markerMap.findUniqueOrThrow({ where: { mapId }, include: { markers: { orderBy: { markerId: 'asc' } } } });
      return { kind: 'done' as const, book: { mapId, revision: map.revision, markers: map.markers.map(toMarker) } };
    });
  }
}
