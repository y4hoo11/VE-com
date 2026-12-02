// safety/inbound/presenters.ts
// 安全の命令への返事（Socket.IO の ack）を作る出し方の関数。純粋な関数（docs/architecture.md の 11.3）
import type { EmergencyStopResult } from '../application/requestEmergencyStop';
import type { ReleaseEmergencyResult } from '../application/releaseEmergency';
import { ESTOP_NOT_DELIVERED, RELEASE_HELD_NOTE, RELEASE_NOT_DELIVERED, SAFETY_ERRORS } from '../wording';

export type AckBody = { ok: boolean; error?: string; note?: string };

export function presentEmergencyStop(r: EmergencyStopResult): AckBody {
  if (r.kind === 'refused') return { ok: false, error: SAFETY_ERRORS[r.reason] };
  // ブローカーにつながっていない場合、命令は再接続まで待たされる。届いていないことを操作者に伝える
  if (!r.connected) return { ok: false, error: ESTOP_NOT_DELIVERED };
  return { ok: true };
}

export function presentRelease(r: ReleaseEmergencyResult): AckBody {
  if (r.kind === 'refused') return { ok: false, error: SAFETY_ERRORS[r.reason] };
  if (!r.connected) return { ok: false, error: RELEASE_NOT_DELIVERED };
  return r.held ? { ok: true, note: RELEASE_HELD_NOTE } : { ok: true };
}
