// settings/application/withdrawChangeRequest.ts
// 申請を取り下げる（申請した本人。処理中＝承認待ち・変更待ちのときだけ）。取り下げた日時を残す。
// 申請の行をロックしてから読み直して決める（承認・反映とほぼ同時に来ても、取り下げた申請を変更待ち・変更済みにしない。SETTINGS-089・112）
import { decideWithdraw } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, Clock, SettingsUnitOfWork } from './ports';
import { refused, type ChangeRequestResult } from './settingChanges';

export function makeWithdrawChangeRequest(deps: { uow: SettingsUnitOfWork; requests: ChangeRequests; events: SettingsEventPublisher; clock: Clock }) {
  const { uow, requests, events, clock } = deps;
  return async (actor: Actor, id: string): Promise<ChangeRequestResult> => {
    const refusal = await uow.run(async (repos): Promise<ChangeRequestResult | null> => {
      const r = await repos.lockRequest(id);
      if (!r) return refused('NOT_FOUND');
      const decided = decideWithdraw(r, actor.id);
      if (decided) return refused(decided);
      await repos.withdraw(id, clock.now());
      return null;
    });
    if (refusal) return refusal;
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
