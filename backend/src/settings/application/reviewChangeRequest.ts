// settings/application/reviewChangeRequest.ts
// 申請を承認・不承認する（管理者。役割は入口の HTTP のルートで確かめる）。不承認はコメント必須。1人でも不承認なら不承認。
// 申請の行をロックしてから読み直して決める（承認・不承認・取り下げ・反映がほぼ同時に来ても、どちらかを先に処理したのと同じ結果にする。SETTINGS-087〜089）
import { decideReview, readReviewDecision } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, SettingsUnitOfWork } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeReviewChangeRequest(deps: { uow: SettingsUnitOfWork; requests: ChangeRequests; events: SettingsEventPublisher }) {
  const { uow, requests, events } = deps;
  return async (actor: Actor, id: string, input: { decision: unknown; comment: string }): Promise<ChangeRequestResult> => {
    const read = readReviewDecision(input.decision, input.comment);
    if ('refusal' in read) return refused(read.refusal);

    const refusal = await uow.run(async (repos): Promise<ChangeRequestResult | null> => {
      const r = await repos.lockRequest(id);
      if (!r) return refused('NOT_FOUND');
      const decided = decideReview(r, actor.id, read.decision);
      if ('refusal' in decided) return refused(decided.refusal);
      await repos.addReview(id, { userId: actor.id, reviewerName: actor.username, decision: read.decision, comment: input.comment || null }, decided.next);
      return null;
    });
    if (refusal) return refusal;
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
