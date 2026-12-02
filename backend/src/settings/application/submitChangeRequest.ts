// settings/application/submitChangeRequest.ts
// 設定変更を申請する（管理者・オペレーター。役割は入口の HTTP のルートで確かめる）。申請すると、すべての管理者の画面に知らせる
import { decideSubmit, isSettingKey, needsPledge, settingItem, settingValues } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, ChangeRequests, Clock, SettingsStore } from './ports';
import { checkValue, invalidValue, refused, type ChangeRequestResult } from './settingChanges';

export interface SubmitInput {
  key: string;
  value: string;
  reason: string;
  effect: string;
  safetyRule: string;
  pledged: boolean;
}

export function makeSubmitChangeRequest(deps: { store: SettingsStore; requests: ChangeRequests; events: SettingsEventPublisher; clock: Clock }) {
  const { store, requests, events, clock } = deps;
  return async (actor: Actor, input: SubmitInput): Promise<ChangeRequestResult> => {
    if (!isSettingKey(input.key)) return refused('UNKNOWN_ITEM');
    const key = input.key;
    const item = settingItem(key);
    const invalid = await checkValue(store, key, input.value);
    if (invalid) return invalidValue(invalid);
    const refusal = decideSubmit(item, input);
    if (refusal) return refused(refusal);

    const current = settingValues(await store.readStored())[key];
    if (current === input.value) return refused('SAME_AS_CURRENT');
    if (await requests.hasOpen(key)) return refused('OPEN_REQUEST_EXISTS');

    const request = await requests.create({
      settingKey: key,
      settingLabel: item.label,
      rank: item.rank,
      currentValue: current,
      requestedValue: input.value,
      reason: input.reason,
      effect: input.effect || null,
      safetyRule: input.safetyRule || null,
      pledgedAt: needsPledge(item) ? clock.now() : null,
      requestedByUserId: actor.id,
      requestedByName: actor.username,
    });
    events.publish([{ type: 'ChangeRequestsChanged' }]);
    return { kind: 'done', request };
  };
}
