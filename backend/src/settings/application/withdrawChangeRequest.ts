// settings/application/withdrawChangeRequest.ts
// 申請を取り下げる（申請した本人。承認待ちのときだけ）
import { decideWithdraw } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeWithdrawChangeRequest(deps: { requests: ChangeRequests; events: SettingsEventPublisher }) {
  const { requests, events } = deps;
  return async (actor: Actor, id: string): Promise<ChangeRequestResult> => {
    const r = await requests.find(id);
    if (!r) return refused('NOT_FOUND');
    const refusal = decideWithdraw(r, actor.id);
    if (refusal) return refused(refusal);
    await requests.withdraw(id);
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
