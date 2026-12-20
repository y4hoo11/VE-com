// 異常停止中の車両の「いまの原因」を、画面に届いている記録から集める。
// 原因は1つとは限らない（緊急停止中に自己位置も見失った、など）。1つだけ覚えて上書きすると、
// 「解除…」と「現在地を設定する」のどちらかが出なくなり、車両を戻せなくなるため。
// 集め方は、運行管理システムが再起動したあとに記録から読み直すのと同じ決まり（domain の restoreEmergencyCauses）
import { EMERGENCY_LOOKBACK_MS, RELEASE_LOG_PREFIX, restoreEmergencyCauses } from '@ve-con/domain';
import type { Log } from './data';

/** vehicleId の原因の集まり。code は記録より先に届いた知らせの原因（あれば足す） */
export function emergencyCauses(logs: readonly Log[], vehicleId: string, now: number, code?: string | null): Set<string> {
  const mine = logs.filter((l) => l.vid === vehicleId);
  const releases = mine.filter((l) => l.level === 'INFO' && l.message.startsWith(RELEASE_LOG_PREFIX)).map((l) => l.at);
  const lastReleaseAt = releases.length ? new Date(Math.max(...releases)) : null;
  const records = mine
    .filter((l) => l.level === 'ERROR' && l.at > now - EMERGENCY_LOOKBACK_MS)
    .map((l) => ({ code: l.details?.code, at: new Date(l.at) }));
  const causes = restoreEmergencyCauses(records, lastReleaseAt) ?? new Set<string>();
  if (code) causes.add(code);
  return causes;
}
