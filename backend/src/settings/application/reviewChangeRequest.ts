// settings/application/reviewChangeRequest.ts
// 申請を承認・不承認する（管理者。役割は入口の HTTP のルートで確かめる）。不承認はコメント必須。1人でも不承認なら不承認
import { decideReview, readReviewDecision } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeReviewChangeRequest(deps: { requests: ChangeRequests; events: SettingsEventPublisher }) {
  const { requests, events } = deps;
  return async (actor: Actor, id: string, input: { decision: unknown; comment: string }): Promise<ChangeRequestResult> => {
    const read = readReviewDecision(input.decision, input.comment);
    if ('refusal' in read) return refused(read.refusal);

    const r = await requests.find(id);
    if (!r) return refused('NOT_FOUND');
    const decided = decideReview(r, actor.id, read.decision);
    if ('refusal' in decided) return refused(decided.refusal);

    await requests.addReview(id, { userId: actor.id, reviewerName: actor.username, decision: read.decision, comment: input.comment || null }, decided.next);
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
