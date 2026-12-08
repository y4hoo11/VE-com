// settings/application/applyChangeRequest.ts
// 承認がそろった申請を、承認した管理者がサイン（自分のパスワード）を付けて反映する（役割は入口の HTTP のルートで確かめる）。
// 申請してから範囲や関係する値が変わっていることがあるので、反映の直前にもう一度値を確かめる
import { decideApply, isSettingKey } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, Clock, SettingsStore, SettingsUnitOfWork, Signatures } from './ports';
import { checkSignature, checkValue, eventsAfterWrite, invalidValue, refused, type ChangeRequestResult } from './settingChanges';

export function makeApplyChangeRequest(deps: {
  uow: SettingsUnitOfWork;
  store: SettingsStore;
  requests: ChangeRequests;
  signatures: Signatures;
  events: SettingsEventPublisher;
  clock: Clock;
}) {
  const { uow, store, requests, signatures, events, clock } = deps;
  /** signature は、反映する管理者が入れ直したパスワード */
  return async (actor: Actor, id: string, input: { signature: string }): Promise<ChangeRequestResult> => {
    const unsigned = await checkSignature(signatures, actor, input.signature);
    if (unsigned) return unsigned;
    const r = await requests.find(id);
    if (!r) return refused('NOT_FOUND');
    const refusal = decideApply(r, actor.id);
    if (refusal) return refused(refusal);
    const key = r.settingKey;
    if (!isSettingKey(key)) return refused('UNKNOWN_ITEM');
    const invalid = await checkValue(store, key, r.requestedValue);
    if (invalid) return invalidValue(invalid);

    await uow.run(async (repos) => {
      await repos.writeSetting(key, r.requestedValue, actor.id);
      await repos.markApplied(id, { appliedValue: r.requestedValue, appliedByName: actor.username, signature: actor.username, appliedAt: clock.now() });
    });
    events.publish(await eventsAfterWrite(store, key, r.requestedValue));
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
