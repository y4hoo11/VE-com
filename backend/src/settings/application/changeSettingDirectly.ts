// settings/application/changeSettingDirectly.ts
// 管理者が L1・L2 の設定を申請なしで変更する（役割は入口の HTTP のルートで確かめる）。サイン（自分のパスワード）を付け、反映済みの申請（direct）として記録を残す
import { canChangeDirectly, isSettingKey, isTextTooLong, settingItem, settingValues } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, Clock, SettingsStore, SettingsUnitOfWork, Signatures } from './ports';
import { checkSignature, checkValue, eventsAfterWrite, invalidValue, refused, type ChangeRequestResult } from './settingChanges';

export function makeChangeSettingDirectly(deps: {
  uow: SettingsUnitOfWork;
  store: SettingsStore;
  requests: ChangeRequests;
  signatures: Signatures;
  events: SettingsEventPublisher;
  clock: Clock;
}) {
  const { uow, store, requests, signatures, events, clock } = deps;
  /** reason は入口が既定の文を入れて渡す（空のときの「管理者による直接の変更」）。signature は、変える管理者が入れ直したパスワード */
  return async (actor: Actor, input: { key: string; value: string; reason: string; signature: string }): Promise<ChangeRequestResult> => {
    if (!isSettingKey(input.key)) return refused('UNKNOWN_ITEM');
    const key = input.key;
    const item = settingItem(key);
    if (!canChangeDirectly(item)) return refused('NEEDS_APPROVAL');
    const unsigned = await checkSignature(signatures, actor, input.signature);
    if (unsigned) return unsigned;
    if (isTextTooLong(input.reason)) return refused('TEXT_TOO_LONG');
    const invalid = await checkValue(store, key, input.value);
    if (invalid) return invalidValue(invalid);

    const current = settingValues(await store.readStored())[key];
    if (current === input.value) return refused('SAME_AS_CURRENT');
    if (await requests.hasOpen(key)) return refused('OPEN_REQUEST_EXISTS');

    const now = clock.now();
    const request = await uow.run(async (repos) => {
      await repos.writeSetting(key, input.value, actor.id);
      return repos.createChangeRequest({
        settingKey: key,
        settingLabel: item.label,
        rank: item.rank,
        currentValue: current,
        requestedValue: input.value,
        reason: input.reason,
        effect: null,
        safetyRule: null,
        pledgedAt: null,
        pledges: [],
        requestedByUserId: actor.id,
        requestedByName: actor.username,
        applied: { direct: true, appliedValue: input.value, appliedByName: actor.username, signature: actor.username, appliedAt: now },
      });
    });
    events.publish(await eventsAfterWrite(store, key, input.value));
    return { kind: 'done', request };
  };
}
