// settings/application/submitChangeRequest.ts
// 設定変更を申請する（管理者・オペレーター。役割は入口の HTTP のルートで確かめる）。申請すると、すべての管理者の画面に知らせる。
// 申請した人を除いた管理者が、要る承認の数より少なければ断る（だれも承認できない申請を作らない。SETTINGS-078）。
// 項目をロックしてから、今の値と処理中の申請を確かめて作る（同じ項目にほぼ同時に申請・直接の変更が来ても、1つだけ通す。SETTINGS-080・081）。
// 作ったら、申請した人を除く管理者に、審査を待つ申請が来たことを知らせる（SETTINGS-076）。
// 危険度は申請の中身で決める（立入禁止エリアは、足すだけなら L2、消すものがあれば L3。domain の changeRank。SETTINGS-114）。決めた危険度を申請に残し、承認の人数もそれで数える
import { CHANGE_REQUEST_PLEDGES, changeRank, decideSubmit, isSettingKey, lacksApprovers, needsPledge, normalizeSettingValue, settingItem, settingValues } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import type { Actor, Approvers, Clock, KnownMaps, Recipients, SettingsUnitOfWork } from './ports';
import { checkValue, invalidValue, refused, type ChangeRequestResult } from './settingChanges';

export interface SubmitInput {
  key: string;
  value: string;
  reason: string;
  effect: string;
  safetyRule: string;
  /** 同意した誓約の文（前後の空白を取ったもの） */
  pledges: readonly string[];
}

export function makeSubmitChangeRequest(deps: { uow: SettingsUnitOfWork; maps: KnownMaps; approvers: Approvers; recipients: Recipients; events: SettingsEventPublisher; clock: Clock }) {
  const { uow, maps, approvers, recipients, events, clock } = deps;
  return async (actor: Actor, input: SubmitInput): Promise<ChangeRequestResult> => {
    if (!isSettingKey(input.key)) return refused('UNKNOWN_ITEM');
    const key = input.key;
    const item = settingItem(key);

    const result = await uow.run(async (repos): Promise<ChangeRequestResult> => {
      await repos.lockSetting(key);
      const invalid = await checkValue(repos, maps, key, input.value);
      if (invalid) return invalidValue(invalid);
      const value = normalizeSettingValue(key, input.value);
      const current = settingValues(await repos.readStored())[key];
      const ranked = { rank: changeRank(key, current, value) };
      const refusal = decideSubmit(ranked, input);
      if (refusal) return refused(refusal);

      if (current === value) return refused('SAME_AS_CURRENT');
      if (await repos.hasOpen(key)) return refused('OPEN_REQUEST_EXISTS');
      const needed = lacksApprovers(ranked.rank, await approvers.countAdminsExcept(actor.id));
      if (needed !== null) return { kind: 'refused', refusal: { code: 'NOT_ENOUGH_APPROVERS', needed } };

      const request = await repos.createChangeRequest({
        settingKey: key,
        settingLabel: item.label,
        rank: ranked.rank,
        currentValue: current,
        requestedValue: value,
        reason: input.reason,
        effect: input.effect || null,
        safetyRule: input.safetyRule || null,
        pledgedAt: needsPledge(ranked) ? clock.now() : null,
        // 同意した文は、決まった3項目の順で残す（送られてきた順や、ほかの文は残さない）
        pledges: needsPledge(ranked) ? [...CHANGE_REQUEST_PLEDGES] : [],
        requestedByUserId: actor.id,
        requestedByName: actor.username,
      });
      return { kind: 'done', request };
    });
    if (result.kind !== 'done') return result;
    const r = result.request;
    events.publish([
      { type: 'ChangeRequestsChanged' },
      { type: 'ReviewRequested', to: await recipients.adminsExcept(actor.id), requestId: r.id, settingLabel: r.settingLabel, rank: r.rank, requestedByName: r.requestedByName },
    ]);
    return result;
  };
}
