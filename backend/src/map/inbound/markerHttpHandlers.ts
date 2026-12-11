// map/inbound/markerHttpHandlers.ts
// マーカーの位置の HTTP の入口。受け取る → ユースケースを呼ぶ → 応答を作る。判断は持たない。
//   GET    /api/maps/:mapId/markers               … だれでも（MAP-072）
//   POST   /api/maps/:mapId/markers               … 管理者だけ（役割は main/routes.ts。MAP-071）ボディ: { revision, marker: { id, mount, x, y, heightM, yawDeg } }
//   PUT    /api/maps/:mapId/markers/:markerId     … 管理者だけ。ボディ: { revision, marker: { mount, x, y, heightM, yawDeg } }
//   DELETE /api/maps/:mapId/markers/:markerId?revision=N … 管理者だけ
// 成功したら { mapId, revision, markers } を返す
import type { Request, Response } from 'express';
import type { MarkerEditResult, MarkerEditing } from '../application/markerEditing';
import { MARKER_HTTP_FAILURES as F, markerRefusal } from '../wording';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

function present(res: Response, result: MarkerEditResult, okStatus: number) {
  if (result.kind === 'refused') {
    const { status, error } = markerRefusal(result.reason, result.markerId);
    return res.status(status).json({ error });
  }
  res.status(okStatus).json(result.book);
}

const editor = (req: Request) => ({ userId: req.user!.id, name: req.user!.username });
const markerIdOf = (req: Request) => Number(req.params.markerId);

export function makeMarkerHttpHandlers(editing: MarkerEditing) {
  const guard = async (req: Request, res: Response, failure: keyof typeof F, run: () => Promise<unknown>) => {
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
        if (!book) return res.status(404).json({ error: markerRefusal('MAP_NOT_FOUND').error });
        res.json(book);
      }),
    add: (req: Request, res: Response) => guard(req, res, 'edit', async () => present(res, await editing.add(editor(req), String(req.params.mapId), req.body ?? {}), 201)),
    update: (req: Request, res: Response) =>
      guard(req, res, 'edit', async () => present(res, await editing.update(editor(req), String(req.params.mapId), markerIdOf(req), req.body ?? {}), 200)),
    remove: (req: Request, res: Response) =>
      guard(req, res, 'edit', async () => {
        const revision = req.query.revision === undefined ? undefined : Number(req.query.revision);
        present(res, await editing.remove(editor(req), String(req.params.mapId), markerIdOf(req), revision), 200);
      }),
  };
}
