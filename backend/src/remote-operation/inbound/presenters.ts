// remote-operation/inbound/presenters.ts
// 遠隔操作の命令への返事（Socket.IO の ack）を作る出し方の関数。純粋な関数（docs/architecture.md の 11.3）
import type { DriveResult } from '../application/manualDrive';
import type { SendCommandResult } from '../application/sendVehicleCommand';
import { COMMAND_NOT_DELIVERED, COMMAND_REFUSALS, DRIVE_NOT_DELIVERED, driveRefusalText, unknownWaypointText } from '../wording';

export type AckBody = { ok: boolean; error?: string };

export function presentDriveResult(r: DriveResult): AckBody {
  if (r.ok) return { ok: true };
  if ('notDelivered' in r) return { ok: false, error: DRIVE_NOT_DELIVERED };
  return { ok: false, error: driveRefusalText(r.refusal) };
}

export function presentCommandResult(r: SendCommandResult): AckBody {
  if (r.ok) return { ok: true };
  if ('notDelivered' in r) return { ok: false, error: COMMAND_NOT_DELIVERED };
  if ('unknownWaypoint' in r) return { ok: false, error: unknownWaypointText(r.unknownWaypoint.target, r.unknownWaypoint.mapId) };
  return { ok: false, error: COMMAND_REFUSALS[r.refusal] };
}
