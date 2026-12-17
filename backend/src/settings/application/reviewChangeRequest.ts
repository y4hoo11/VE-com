// settings/application/reviewChangeRequest.ts
// 申請を承認・不承認する（管理者。役割は入口の HTTP のルートで確かめる）。不承認はコメント必須。1人でも不承認なら不承認。
// 申請の行をロックしてから読み直して決める（承認・不承認・取り下げ・反映がほぼ同時に来ても、どちらかを先に処理したのと同じ結果にする。SETTINGS-087〜089）。
// 外した項目の申請は、承認だけを断る（SETTINGS-120）。
// 不承認になったら申請者にお知らせを作り（SETTINGS-091・092）、変更待ちになったら承認した管理者に知らせる（SETTINGS-086）
import { ChangeRequestStatus, decideReview, isSettingKey, readReviewDecision, ReviewDecision } from '@ve-con/domain';
import type { SettingsEvent, SettingsEventPublisher } from './events';
import { noticeCutoff, noticeView } from './notices';
import type { Actor, ChangeRequests, Clock, SettingsUnitOfWork } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeReviewChangeRequest(deps: { uow: SettingsUnitOfWork; requests: ChangeRequests; events: SettingsEventPublisher; clock: Clock }) {
  const { uow, requests, events, clock } = deps;
  return async (actor: Actor, id: string, input: { decision: unknown; comment: string }): Promise<ChangeRequestResult> => {
    const read = readReviewDecision(input.decision, input.comment);
    if ('refusal' in read) return refused(read.refusal);

    const result = await uow.run(async (repos): Promise<ChangeRequestResult | { kind: 'reviewed'; events: SettingsEvent[] }> => {
      const r = await repos.lockRequest(id);
      if (!r) return refused('NOT_FOUND');
      const decided = decideReview(r, actor.id, read.decision);
      if ('refusal' in decided) return refused(decided.refusal);
      // 今の一覧から外した項目（登録地点など）の申請は、承認しない。不承認と取り下げはできるので、処理中のまま残らない（SETTINGS-120）
      if (read.decision === ReviewDecision.APPROVE && !isSettingKey(r.settingKey)) return refused('UNKNOWN_ITEM');
      await repos.addReview(id, { userId: actor.id, reviewerName: actor.username, decision: read.decision, comment: input.comment || null }, decided.next);

      const after: SettingsEvent[] = [];
      if (decided.next === ChangeRequestStatus.REJECTED && r.requestedByUserId) {
        const notices = await repos.createNotices('REJECTED', id, [r.requestedByUserId], noticeCutoff(clock.now()));
        after.push({ type: 'NoticesCreated', notices: notices.map((n) => ({ userId: n.userId, notice: noticeView(n) })) });
      }
      if (decided.next === ChangeRequestStatus.APPROVED && r.status === ChangeRequestStatus.PENDING) {
        const approvers = [...r.reviews.filter((v) => v.decision === ReviewDecision.APPROVE).map((v) => v.userId), actor.id].filter((u): u is string => !!u);
        after.push({ type: 'ApplyRequested', to: approvers, requestId: r.id, settingKey: r.settingKey, settingLabel: r.settingLabel, requestedValue: r.requestedValue });
      }
      return { kind: 'reviewed', events: after };
    });
    if (result.kind === 'refused') return result;
    events.publish([{ type: 'ChangeRequestsChanged' }, ...(result.kind === 'reviewed' ? result.events : [])]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
