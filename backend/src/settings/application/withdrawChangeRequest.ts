// settings/application/withdrawChangeRequest.ts
// 申請を取り下げる（申請した本人。処理中＝承認待ち・変更待ちのときだけ）。取り下げた日時を残す
import { decideWithdraw } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, Clock } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeWithdrawChangeRequest(deps: { requests: ChangeRequests; events: SettingsEventPublisher; clock: Clock }) {
  const { requests, events, clock } = deps;
  return async (actor: Actor, id: string): Promise<ChangeRequestResult> => {
    const r = await requests.find(id);
    if (!r) return refused('NOT_FOUND');
    const refusal = decideWithdraw(r, actor.id);
    if (refusal) return refused(refusal);
    await requests.withdraw(id, clock.now());
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
