// 設定と承認の application の単体テスト（ポートを偽物にして、主な分かれ道だけ。外から見た動きはシナリオのテストが確かめる）
import { describe, expect, test } from 'vitest';
import { CHANGE_REQUEST_PLEDGES, type StoredSettings } from '@ve-con/domain';
import type { SettingsEvent } from './events';
import type { Actor, ChangeRequestRecord, ChangeRequests, NewChangeRequest, SettingsRepositories, SettingsUnitOfWork } from './ports';
import { makeSubmitChangeRequest } from './submitChangeRequest';
import { makeApplyChangeRequest } from './applyChangeRequest';
import { makeChangeSettingDirectly } from './changeSettingDirectly';

const NOW = new Date('2026-12-02T00:00:00Z');
const admin: Actor = { id: 'a1', username: 'admin', role: 'ADMIN' };
const admin2: Actor = { id: 'a2', username: 'admin2', role: 'ADMIN' };

function setup(stored: StoredSettings = {}) {
  const rows: ChangeRequestRecord[] = [];
  const written: [string, string][] = [];
  const events: SettingsEvent[] = [];
  const notices: unknown[] = [];
  const record = (data: NewChangeRequest): ChangeRequestRecord => {
    const r: ChangeRequestRecord = {
      id: `r${rows.length + 1}`,
      ...data,
      status: data.applied ? 'APPLIED' : 'PENDING',
      direct: !!data.applied,
      appliedValue: data.applied?.appliedValue ?? null,
      appliedByName: data.applied?.appliedByName ?? null,
      signature: data.applied?.signature ?? null,
      appliedAt: data.applied?.appliedAt ?? null,
      withdrawnAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      reviews: [],
    };
    rows.push(r);
    return r;
  };
  const requests: ChangeRequests = {
    list: async () => rows,
    find: async (id) => rows.find((r) => r.id === id) ?? null,
    listOpen: async () => rows.filter((r) => r.status === 'PENDING' || r.status === 'APPROVED'),
  };
  // 知らせる相手。管理者は a1・a2・a3、全員はそれにオペレーター o1 を足した人
  const recipients = {
    adminsExcept: async (id: string) => ['a1', 'a2', 'a3'].filter((u) => u !== id),
    everyoneExcept: async (id: string) => ['a1', 'a2', 'a3', 'o1'].filter((u) => u !== id),
  };
  // ロックは何もしない（同時に来る操作は、シナリオのテストが本物の DB で確かめる）
  const repos: SettingsRepositories = {
    readStored: async () => ({ ...stored }),
    lockSetting: async () => {},
    lockRequest: async (id) => rows.find((r) => r.id === id) ?? null,
    hasOpen: async (key) => rows.some((r) => r.settingKey === key && (r.status === 'PENDING' || r.status === 'APPROVED')),
    addReview: async () => {},
    withdraw: async () => {},
    writeSetting: async (key, value) => {
      written.push([key, value]);
      stored[key] = value;
    },
    markApplied: async (id, applied) => {
      Object.assign(rows.find((r) => r.id === id)!, { status: 'APPLIED', ...applied });
    },
    createChangeRequest: async (data) => record(data),
    createNotices: async (kind, requestId, userIds) => {
      const request = rows.find((r) => r.id === requestId)!;
      return userIds.map((userId, i) => ({ id: `n${notices.length + i + 1}`, userId, kind, createdAt: NOW, request }));
    },
  };
  const uow: SettingsUnitOfWork = { run: (work) => work(repos) };
  // 申請した人を除いた管理者の数（承認できる人が足りるかを見る）。既定は2人
  const approvers = { others: 2, countAdminsExcept: async () => approvers.others };
  // サインは自分のパスワード。だれのパスワードも「<ユーザーID>-pw」とする
  const signatures = { matches: async (userId: string, password: string) => password === `${userId}-pw` };
  const deps = { uow, maps: { has: (id: string) => ['demo_map', 'warehouse_a'].includes(id) }, recipients, store: { readStored: async () => ({ ...stored }) }, requests, approvers, signatures, events: { publish: (list: readonly SettingsEvent[]) => events.push(...list) }, clock: { now: () => NOW } };
  return { deps, rows, written, events, approvers };
}

describe('申請', () => {
  test('今の値と同じ・処理中の申請があるときは断り、申請したら、申請が変わった合図と、申請した人を除く管理者への審査の知らせを出す', async () => {
    const { deps, rows, events } = setup();
    const submit = makeSubmitChangeRequest(deps);
    const input = { key: 'battWarn', value: '30', reason: 'r', effect: 'e', safetyRule: '', pledges: [] };
    expect(await submit(admin, input)).toEqual({ kind: 'refused', refusal: { code: 'SAME_AS_CURRENT' } });
    const done = await submit(admin, { ...input, value: '35' });
    expect(done.kind).toBe('done');
    expect(rows[0]).toMatchObject({ currentValue: '30', requestedValue: '35', pledgedAt: null, effect: 'e', safetyRule: null });
    expect(events).toEqual([
      { type: 'ChangeRequestsChanged' },
      { type: 'ReviewRequested', to: ['a2', 'a3'], requestId: 'r1', settingLabel: rows[0].settingLabel, rank: 2, requestedByName: 'admin' },
    ]);
    expect(await submit(admin, { ...input, value: '36' })).toEqual({ kind: 'refused', refusal: { code: 'OPEN_REQUEST_EXISTS' } });
  });

  test('電池の順番は今の値と比べる', async () => {
    const { deps } = setup({ battWarn: '25' });
    const result = await makeSubmitChangeRequest(deps)(admin, { key: 'battMin', value: '25', reason: 'r', effect: 'e', safetyRule: '', pledges: [] });
    expect(result).toEqual({ kind: 'refused', refusal: { code: 'INVALID_VALUE', refusal: { code: 'BATTERY_ORDER' } } });
  });

  test('申請した人を除いた管理者が、要る承認の数より少なければ断り、申請は作らない', async () => {
    const { deps, rows, approvers } = setup();
    approvers.others = 1;
    const submit = makeSubmitChangeRequest(deps);
    const l3 = { key: 'maxSpeed', value: '0.30', reason: 'r', effect: 'e', safetyRule: 's', pledges: [...CHANGE_REQUEST_PLEDGES] };
    expect(await submit(admin, l3)).toEqual({ kind: 'refused', refusal: { code: 'NOT_ENOUGH_APPROVERS', needed: 2 } });
    expect(rows).toEqual([]);
    approvers.others = 2;
    expect((await submit(admin, l3)).kind).toBe('done');
    // 同意した誓約の文を、決まった3項目の順で残す
    expect(rows[0]).toMatchObject({ pledgedAt: NOW, pledges: [...CHANGE_REQUEST_PLEDGES] });
  });

  test('知らない項目は断る', async () => {
    const { deps } = setup();
    expect(await makeSubmitChangeRequest(deps)(admin, { key: 'nope', value: '1', reason: 'r', effect: '', safetyRule: '', pledges: [] })).toEqual({
      kind: 'refused',
      refusal: { code: 'UNKNOWN_ITEM' },
    });
  });
});

describe('反映・直接の変更', () => {
  test('承認した管理者が反映すると書き、設定 → 申請 → 地図の順に知らせる', async () => {
    const { deps, rows, written, events } = setup();
    await makeSubmitChangeRequest(deps)(admin, { key: 'map', value: 'warehouse_a', reason: 'r', effect: 'e', safetyRule: '', pledges: [] });
    rows[0].status = 'APPROVED';
    rows[0].reviews.push({ id: 1n, requestId: 'r1', userId: admin2.id, reviewerName: admin2.username, decision: 'APPROVE', comment: null, createdAt: NOW });
    events.length = 0;
    const apply = makeApplyChangeRequest(deps);
    expect(await apply(admin, 'r1', { signature: 'a1-pw' })).toEqual({ kind: 'refused', refusal: { code: 'NOT_APPROVER' } });
    expect(await apply(admin2, 'r1', { signature: 'a1-pw' })).toEqual({ kind: 'refused', refusal: { code: 'SIGNATURE_MISMATCH' } });
    expect(await apply(admin2, 'r1', { signature: '' })).toEqual({ kind: 'refused', refusal: { code: 'SIGNATURE_REQUIRED' } });
    const done = await apply(admin2, 'r1', { signature: 'a2-pw' });
    expect(done.kind).toBe('done');
    expect(written).toEqual([['map', 'warehouse_a']]);
    expect(rows[0]).toMatchObject({ status: 'APPLIED', appliedValue: 'warehouse_a', appliedByName: 'admin2', signature: 'admin2', appliedAt: NOW });
    expect(events.map((e) => e.type)).toEqual(['SettingsChanged', 'ChangeRequestsChanged', 'ActiveMapChanged', 'NoticesCreated']);
    expect(events[0]).toMatchObject({ key: 'map', values: { map: 'warehouse_a' } });
    // 反映した人（a2）を除く全員に、設定が変わったお知らせ
    const created = events[3] as Extract<SettingsEvent, { type: 'NoticesCreated' }>;
    expect(created.notices.map((n) => n.userId)).toEqual(['a1', 'a3', 'o1']);
    expect(created.notices[0].notice).toMatchObject({ kind: 'APPLIED', settingKey: 'map', after: 'warehouse_a', by: 'admin2', comment: null });
  });

  test('今の一覧に無い項目の申請は、変更済みならその断りを先に返し、変更待ちなら「不明な項目」で断る', async () => {
    const { deps, rows } = setup();
    await makeSubmitChangeRequest(deps)(admin, { key: 'logRetention', value: '120', reason: 'r', effect: '', safetyRule: '', pledges: [] });
    rows[0].settingKey = 'agv.max_speed_kmh_old';
    rows[0].reviews.push({ id: 1n, requestId: 'r1', userId: admin2.id, reviewerName: admin2.username, decision: 'APPROVE', comment: null, createdAt: NOW });
    const apply = makeApplyChangeRequest(deps);
    rows[0].status = 'APPLIED';
    expect(await apply(admin2, 'r1', { signature: 'a2-pw' })).toEqual({ kind: 'refused', refusal: { code: 'ALREADY_APPLIED' } });
    rows[0].status = 'APPROVED';
    expect(await apply(admin2, 'r1', { signature: 'a2-pw' })).toEqual({ kind: 'refused', refusal: { code: 'UNKNOWN_ITEM' } });
  });

  test('L3 は直接変えられない。L2 は直接変えて、反映済みの記録を残す（地図でなければ地図の知らせは無い）', async () => {
    const { deps, rows, events } = setup();
    const direct = makeChangeSettingDirectly(deps);
    expect(await direct(admin, { key: 'maxSpeed', value: '0.30', reason: 'x', signature: 'a1-pw' })).toEqual({ kind: 'refused', refusal: { code: 'NEEDS_APPROVAL' } });
    expect(await direct(admin, { key: 'autoDispatch', value: 'ON', reason: 'あ'.repeat(501), signature: 'a1-pw' })).toEqual({ kind: 'refused', refusal: { code: 'TEXT_TOO_LONG' } });
    const done = await direct(admin, { key: 'autoDispatch', value: 'ON', reason: 'あ'.repeat(500), signature: 'a1-pw' });
    expect(done.kind).toBe('done');
    expect(rows[0]).toMatchObject({ status: 'APPLIED', direct: true, currentValue: 'OFF', appliedValue: 'ON', appliedAt: NOW });
    expect(events.map((e) => e.type)).toEqual(['SettingsChanged', 'ChangeRequestsChanged', 'NoticesCreated']);
  });
});

describe('使用する地図（SETTINGS-119）', () => {
  test('画面で示せる地図に無い地図は、申請も、直接の変更も、反映も断る', async () => {
    const { deps, rows, written } = setup();
    const unknown = { kind: 'refused', refusal: { code: 'INVALID_VALUE', refusal: { code: 'UNKNOWN_MAP', mapId: 'nai_map' } } };
    expect(await makeSubmitChangeRequest(deps)(admin, { key: 'map', value: 'nai_map', reason: 'r', effect: 'e', safetyRule: '', pledges: [] })).toEqual(unknown);
    expect(await makeChangeSettingDirectly(deps)(admin, { key: 'map', value: 'nai_map', reason: 'x', signature: 'a1-pw' })).toEqual(unknown);
    expect(rows).toEqual([]);

    // 申請したあとに地図のファイルが無くなったら、反映もしない
    await makeSubmitChangeRequest(deps)(admin, { key: 'map', value: 'warehouse_a', reason: 'r', effect: 'e', safetyRule: '', pledges: [] });
    rows[0].status = 'APPROVED';
    rows[0].reviews.push({ id: 1n, requestId: 'r1', userId: admin2.id, reviewerName: admin2.username, decision: 'APPROVE', comment: null, createdAt: NOW });
    const apply = makeApplyChangeRequest({ ...deps, maps: { has: () => false } });
    expect(await apply(admin2, 'r1', { signature: 'a2-pw' })).toEqual({ kind: 'refused', refusal: { code: 'INVALID_VALUE', refusal: { code: 'UNKNOWN_MAP', mapId: 'warehouse_a' } } });
    expect(written).toEqual([]);
  });
});
