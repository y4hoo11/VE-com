// fleet-monitoring/inbound/httpHandlers.ts
// 車両の HTTP の入口（GET/POST /api/vehicles、GET/PATCH/DELETE /api/vehicles/:id、POST /api/vehicles/:id/test-online、GET /api/logs）。
// 受け取る → ユースケースを呼ぶ → 出し方の関数で応答を作る。判断は持たない。前は fleet-monitoring/agvController.ts・logController.ts。
// 役割（管理者だけ）は main/routes.ts のルートで確かめる
import type { Request, Response } from 'express';
import type { FleetQueries } from '../application/fleetQueries';
import type { ManageVehicles } from '../application/manageVehicles';
import { getStringParam } from '../../shared/httpParams';
import { FLEET_HTTP_ERRORS as E } from '../wording';
import { presentVehicle, presentVehicleResult, readLogQuery } from './presenters';
import { log } from '../log';
import { httpFailure } from '../../shared/outbound/logEntries';

export function makeFleetHttpHandlers(deps: { queries: FleetQueries; manage: ManageVehicles }) {
  const { queries, manage } = deps;
  return {
    list: async (_req: Request, res: Response) => {
      try {
        res.json((await queries.listVehicles()).map(presentVehicle));
      } catch {
        res.status(500).json({ error: E.listFailed });
      }
    },

    detail: async (req: Request, res: Response) => {
      const vehicleId = getStringParam(req.params.id);
      if (!vehicleId) return res.status(400).json({ error: E.invalidId });
      try {
        const vehicle = await queries.vehicleDetail(vehicleId);
        if (!vehicle) return res.status(404).json({ error: E.notFound });
        res.json(vehicle);
      } catch (error) {
        // タスク付きで読めなかったときは、車両だけを返す（前の agvController.ts と同じ）
        try {
          const fallback = await queries.findVehicle(vehicleId);
          if (!fallback) return res.status(404).json({ error: E.notFound });
          return res.json(presentVehicle(fallback));
        } catch (fallbackError) {
          // 500 の元は、車両だけを読み直したときの失敗。タスク付きで読めなかった理由も添える
          const entry = httpFailure('車両の取得が失敗した（タスク付きでも、車両だけでも読めなかった）', fallbackError, req);
          log.error({ ...entry, detail: { ...entry.detail, firstError: error instanceof Error ? error.message : String(error) } });
          return res.status(500).json({ error: E.detailFailed });
        }
      }
    },

    /** POST /api/vehicles  ボディ: { id, name, cameraUrl?, camera2Url? } */
    create: async (req: Request, res: Response) => {
      try {
        const { status, body } = presentVehicleResult(await manage.register(req.body ?? {}), 201);
        res.status(status).json(body);
      } catch (error) {
        log.error(httpFailure('車両の登録が失敗した', error, req));
        res.status(500).json({ error: E.createFailed });
      }
    },

    /** PATCH /api/vehicles/:id  ボディ: { name, cameraUrl?, camera2Url? }（カメラは送られたものだけ変える） */
    update: async (req: Request, res: Response) => {
      const id = getStringParam(req.params.id);
      if (!id) return res.status(400).json({ error: E.invalidId });
      try {
        const { status, body } = presentVehicleResult(await manage.update(id, req.body ?? {}), 200);
        res.status(status).json(body);
      } catch (error) {
        log.error(httpFailure('車両の更新が失敗した', error, req));
        res.status(500).json({ error: E.updateFailed });
      }
    },

    /** DELETE /api/vehicles/:id */
    remove: async (req: Request, res: Response) => {
      const id = getStringParam(req.params.id);
      if (!id) return res.status(400).json({ error: E.invalidId });
      try {
        const result = await manage.remove(id);
        if (result.kind === 'refused') {
          const { status, body } = presentVehicleResult(result, 200);
          return res.status(status).json(body);
        }
        res.json({ ok: true });
      } catch (error) {
        log.error(httpFailure('車両の削除が失敗した', error, req));
        res.status(500).json({ error: E.deleteFailed });
      }
    },

    /**
     * 【仮】テスト用：車両を手動でオンライン／オフラインにする（実機なしで画面の動きを確かめるため）
     * POST /api/vehicles/:id/test-online  ボディ: { online: boolean }（ADMIN のみ）。実機の確認ができるようになったら、ルート・画面のボタンごと消す
     */
    testOnline: async (req: Request, res: Response) => {
      const id = getStringParam(req.params.id);
      const online = req.body?.online;
      if (!id) return res.status(400).json({ error: E.invalidId });
      if (typeof online !== 'boolean') return res.status(400).json({ error: E.invalidOnline });
      try {
        const { status, body } = presentVehicleResult(await manage.setTestOnline(id, online, req.user?.username ?? '不明'), 200);
        res.status(status).json(body);
      } catch (error) {
        log.error(httpFailure('テスト用のオンラインの切り替えが失敗した', error, req));
        res.status(500).json({ error: E.testOnlineFailed });
      }
    },

    /**
     * GET /api/logs
     * クエリ（すべて任意）: vehicleId、level（INFO|WARN|ERROR。カンマ区切りで複数可）、from・to（ISO 形式。from 以上・to 未満）、
     * q（メッセージに含まれる文字）、limit（1〜1000。既定50）、offset。新しい順に返す。条件に合う全件数をヘッダー X-Total-Count に入れる
     */
    logs: async (req: Request, res: Response) => {
      try {
        const query = readLogQuery(req.query);
        if ('error' in query) return res.status(400).json({ error: query.error });
        const { logs, total } = await queries.listLogs(query);
        res.set('X-Total-Count', String(total));
        res.json(logs);
      } catch (error) {
        log.error(httpFailure('車両の記録の取得が失敗した', error, req));
        res.status(500).json({ error: E.logsFailed });
      }
    },
  };
}
