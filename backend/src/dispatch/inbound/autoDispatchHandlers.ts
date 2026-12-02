// dispatch/inbound/autoDispatchHandlers.ts
// 自動割り当ての HTTP のハンドラー：状態を見る（GET /api/dispatch/auto）・いますぐ1回走らせる（POST /api/dispatch/auto/run）
import type { Request, Response } from 'express';
import type { AutoDispatchScheduler } from './autoDispatchScheduler';
import { presentAutoDispatchStatus } from './presenters';

export function makeAutoDispatchHandlers(scheduler: AutoDispatchScheduler) {
  return {
    status: (_req: Request, res: Response) => {
      res.json(presentAutoDispatchStatus(scheduler.status()));
    },
    runNow: async (_req: Request, res: Response) => {
      try {
        const assigned = await scheduler.runNow();
        res.json({ assigned, ...presentAutoDispatchStatus(scheduler.status()) });
      } catch (e) {
        console.error('自動割り当てエラー:', e);
        res.status(500).json({ error: '自動割り当てに失敗しました' });
      }
    },
  };
}
