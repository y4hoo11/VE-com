// settings/application/applyChangeRequest.ts
// 承認がそろった申請を、承認した管理者がサイン（自分のパスワード）を付けて反映する（役割は入口の HTTP のルートで確かめる）。
// 申請してから範囲や関係する値が変わっていることがあるので、反映の直前にもう一度値を確かめる。
// 項目 → 申請の順にロックしてから読み直して決める（反映・取り下げ・不承認がほぼ同時に来ても、反映は1回だけ、取り下げた申請の値は入れない。SETTINGS-101・112）
import { decideApply, isSettingKey } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequestRecord, ChangeRequests, Clock, SettingsStore, SettingsUnitOfWork, Signatures } from './ports';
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
    // どの項目をロックするかを知るために読む（申請の項目は変わらないので、ロックの前に読んでよい）
    const found = await requests.find(id);
    if (!found) return refused('NOT_FOUND');
    const key = found.settingKey;
    // 今の一覧に無い項目は反映できない。変更済みなどの申請なら、その断り（ALREADY_APPLIED など）を先に返す
    if (!isSettingKey(key)) return refused(decideApply(found, actor.id) ?? 'UNKNOWN_ITEM');

    const result = await uow.run(async (repos): Promise<ChangeRequestResult | { kind: 'applied'; request: ChangeRequestRecord }> => {
      await repos.lockSetting(key);
      const r = await repos.lockRequest(id);
      if (!r) return refused('NOT_FOUND');
      const refusal = decideApply(r, actor.id);
      if (refusal) return refused(refusal);
      const invalid = await checkValue(repos, key, r.requestedValue);
      if (invalid) return invalidValue(invalid);
      await repos.writeSetting(key, r.requestedValue, actor.id);
      await repos.markApplied(id, { appliedValue: r.requestedValue, appliedByName: actor.username, signature: actor.username, appliedAt: clock.now() });
      return { kind: 'applied', request: r };
    });
    if (result.kind !== 'applied') return result;
    events.publish(await eventsAfterWrite(store, key, result.request.requestedValue));
    return { kind: 'done', request: (await requests.find(id))! };
  };
}
