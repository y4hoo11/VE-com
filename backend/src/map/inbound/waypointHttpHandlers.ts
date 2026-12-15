// map/inbound/waypointHttpHandlers.ts
// 地点の HTTP の入口。受け取る → ユースケースを呼ぶ → 応答を作る。判断は持たない。
//   GET    /api/maps/:mapId/waypoints                   … だれでも
//   POST   /api/maps/:mapId/waypoints                   … 管理者だけ（役割は main/routes.ts。MAP-051）ボディ: { revision, waypoint: { name, x, y, thetaDeg?, aliases, charger } }
//   PUT    /api/maps/:mapId/waypoints/:name             … 管理者だけ。ボディは足すときと同じ（名前を変えるときは waypoint.name に新しい名前）
//   DELETE /api/maps/:mapId/waypoints/:name?revision=N  … 管理者だけ
// 成功したら { mapId, revision, waypoints } を返す。タスクが使っていて断るときは、使っているタスク（tasks）も返す（MAP-047）
import type { Request, Response } from 'express';
import type { WaypointEditResult, WaypointEditing } from '../application/waypointEditing';
import { WAYPOINT_HTTP_FAILURES as F, waypointRefusal } from '../wording';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

function present(res: Response, result: WaypointEditResult, okStatus: number) {
  if (result.kind === 'refused') {
    const { status, error } = waypointRefusal(result);
    return res.status(status).json(result.refusal === 'USED_BY_TASKS' ? { error, tasks: result.tasks } : { error });
  }
  res.status(okStatus).json(result.book);
}

const editor = (req: Request) => ({ userId: req.user!.id, name: req.user!.username });
const nameOf = (req: Request) => String(req.params.name);

export function makeWaypointHttpHandlers(editing: WaypointEditing) {
  const guard = async (req: Request, res: Response, failure: keyof typeof F, run: () => Promise<unknown> | unknown) => {
    try {
      await run();
    } catch (error) {
      log.error(httpFailure(F[failure].log, error, req));
      res.status(500).json({ error: F[failure].error });
    }
  };

  return {
    list: (req: Request, res: Response) =>
      guard(req, res, 'list', async () => {
        const book = await editing.list(String(req.params.mapId));
        if (!book) return res.status(404).json({ error: waypointRefusal({ refusal: 'MAP_NOT_FOUND' }).error });
        res.json(book);
      }),
    add: (req: Request, res: Response) => guard(req, res, 'edit', async () => present(res, await editing.add(editor(req), String(req.params.mapId), req.body ?? {}), 201)),
    update: (req: Request, res: Response) =>
      guard(req, res, 'edit', async () => present(res, await editing.update(editor(req), String(req.params.mapId), nameOf(req), req.body ?? {}), 200)),
    remove: (req: Request, res: Response) =>
      guard(req, res, 'edit', async () => {
        const revision = req.query.revision === undefined ? undefined : Number(req.query.revision);
        present(res, await editing.remove(editor(req), String(req.params.mapId), nameOf(req), revision), 200);
      }),
  };
}
