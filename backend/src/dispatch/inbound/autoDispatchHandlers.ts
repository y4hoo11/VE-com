// dispatch/inbound/autoDispatchHandlers.ts
// 自動割り当ての HTTP のハンドラー：状態を見る（GET /api/dispatch/auto）・いますぐ1回走らせる（POST /api/dispatch/auto/run）
import type { Request, Response } from 'express';
import type { AutoDispatchScheduler } from './autoDispatchScheduler';
import { presentAutoDispatchStatus } from './presenters';
import { loggerFor, httpFailure } from '../../shared/outbound/logging';

const log = loggerFor('dispatch');

export function makeAutoDispatchHandlers(scheduler: AutoDispatchScheduler) {
  return {
    status: (_req: Request, res: Response) => {
      res.json(presentAutoDispatchStatus(scheduler.status()));
    },
    runNow: async (req: Request, res: Response) => {
      try {
        const assigned = await scheduler.runNow();
        res.json({ assigned, ...presentAutoDispatchStatus(scheduler.status()) });
      } catch (e) {
        log.error({ ...httpFailure('自動割り当てを今すぐ走らせる処理が失敗した', e, req), event: 'AUTO_ASSIGN_FAILED' });
        res.status(500).json({ error: '自動割り当てに失敗しました' });
      }
    },
  };
}
