// settings/application/changeSettingDirectly.ts
// 管理者が L1・L2 の設定を申請なしで変更する（役割は入口の HTTP のルートで確かめる）。危険度は変更の中身で決める（立入禁止エリアは、足すだけなら L2、消すものがあれば L3。SETTINGS-113）。サイン（自分のパスワード）を付け、反映済みの申請（direct）として記録を残す。
// 項目をロックしてから、今の値と処理中の申請を確かめて書く（同じ項目の申請とほぼ同時に来ても、値と申請したときの値を食い違わせない。SETTINGS-081）。
// 変えたら、申請の反映と同じく、変えた人を除く全員に、設定が変わったお知らせを作る（SETTINGS-115 にそろえた）
import { canChangeDirectly, changeRank, isSettingKey, isTextTooLong, normalizeSettingValue, settingItem, settingValues } from '@ve-con/domain';
import type { SettingsEventPublisher } from './events';
import { noticeCutoff, noticeView } from './notices';
import type { Actor, ChangeRequestRecord, Clock, KnownMaps, Recipients, SettingNoticeRecord, SettingsStore, SettingsUnitOfWork, Signatures } from './ports';
import { checkSignature, checkValue, eventsAfterWrite, invalidValue, refused, type ChangeRequestResult } from './settingChanges';

export function makeChangeSettingDirectly(deps: {
  uow: SettingsUnitOfWork;
  store: SettingsStore;
  maps: KnownMaps;
  signatures: Signatures;
  recipients: Recipients;
  events: SettingsEventPublisher;
  clock: Clock;
}) {
  const { uow, store, maps, signatures, recipients, events, clock } = deps;
  /** reason は入口が既定の文を入れて渡す（空のときの「管理者による直接の変更」）。signature は、変える管理者が入れ直したパスワード */
  return async (actor: Actor, input: { key: string; value: string; reason: string; signature: string }): Promise<ChangeRequestResult> => {
    if (!isSettingKey(input.key)) return refused('UNKNOWN_ITEM');
    const key = input.key;
    const item = settingItem(key);
    // 危険度が中身で決まる項目（立入禁止エリア）は、今の値と比べて決める。ロックしたあとにも確かめ直す（その間に値が変わることがあるため）
    const rankNow = async (store: SettingsStore) => ({ rank: changeRank(key, settingValues(await store.readStored())[key], normalizeSettingValue(key, input.value)) });
    if (!canChangeDirectly(await rankNow(store))) return refused('NEEDS_APPROVAL');
    const unsigned = await checkSignature(signatures, actor, input.signature);
    if (unsigned) return unsigned;
    if (isTextTooLong(input.reason)) return refused('TEXT_TOO_LONG');

    const result = await uow.run(async (repos): Promise<ChangeRequestResult | { kind: 'changed'; request: ChangeRequestRecord; notices: SettingNoticeRecord[] }> => {
      await repos.lockSetting(key);
      const invalid = await checkValue(repos, maps, key, input.value);
      if (invalid) return invalidValue(invalid);
      const ranked = await rankNow(repos);
      if (!canChangeDirectly(ranked)) return refused('NEEDS_APPROVAL');
      const value = normalizeSettingValue(key, input.value);
      const current = settingValues(await repos.readStored())[key];
      if (current === value) return refused('SAME_AS_CURRENT');
      if (await repos.hasOpen(key)) return refused('OPEN_REQUEST_EXISTS');

      await repos.writeSetting(key, value, actor.id);
      const request = await repos.createChangeRequest({
        settingKey: key,
        settingLabel: item.label,
        rank: ranked.rank,
        currentValue: current,
        requestedValue: value,
        reason: input.reason,
        effect: null,
        safetyRule: null,
        pledgedAt: null,
        pledges: [],
        requestedByUserId: actor.id,
        requestedByName: actor.username,
        applied: { direct: true, appliedValue: value, appliedByName: actor.username, signature: actor.username, appliedAt: clock.now() },
      });
      const notices = await repos.createNotices('APPLIED', request.id, await recipients.everyoneExcept(actor.id), noticeCutoff(clock.now()));
      return { kind: 'changed', request, notices };
    });
    if (result.kind !== 'changed') return result;
    events.publish([
      ...(await eventsAfterWrite(store, key, result.request.requestedValue)),
      { type: 'NoticesCreated', notices: result.notices.map((n) => ({ userId: n.userId, notice: noticeView(n) })) },
    ]);
    return { kind: 'done', request: result.request };
  };
}
