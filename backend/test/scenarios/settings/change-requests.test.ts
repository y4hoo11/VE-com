// spec/settings/change-requests.feature のシナリオのテスト。外の窓口（HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// Background の利用者（管理者 kanri_a・kanri_b・kanri_c、オペレーター ope_a・ope_b、閲覧者 etsuran）は、テストごとに作ってログインする。
// 設定の値（ログの保存期間 90・バッテリー警告 30・割り当てない電池残量 20・最高速度 0.40 m/s）は、どれも既定値なので入れない。
// シナリオの日時（2026-12-03 11:00 など）は、テストでは今の時刻を使い、操作の前後に挟まれていることと、回答の順を確かめる。
//
// 画面だけが決めること（SETTINGS-084 の申請を始められないこと・098 の確かめ・099 の自分の申請の見分け）は、frontend のテストが確かめる。
// 立入禁止エリア（SETTINGS-113・114）の画面の操作（地図の上で四角を描く・今あるエリアを選ぶ）は、frontend のテストが確かめる。
import { expect, test, vi } from 'vitest';
import { ChangeRequestStatus, ReviewDecision, type Prisma } from '@prisma/client';
import { givenSetting, givenTask, givenVehicle, setupScenario, testDb, TEST_PASSWORD, type ApiClient, type ApiResponse, type RoleName } from '../../support';

const world = setupScenario();

const FORBIDDEN = 'この操作を行う権限がありません';
const NOT_PENDING = 'この申請は承認待ちではありません';
const OPEN_EXISTS = 'この項目には、処理中の申請がすでにあります';
const TOO_LONG = '内容が長すぎます（500文字まで）';
const PLEDGES = ['上記の安全ルールを守り、関係者に周知します。', '問題が起きたときは、直ちに報告し、元の値へ戻す申請をします。', '安全上限を超える運用は行いません。'];

// ---- Background の利用者 ----

type Name = 'kanri_a' | 'kanri_b' | 'kanri_c' | 'ope_a' | 'ope_b' | 'etsuran';
const ROLES: Record<Name, RoleName> = { kanri_a: 'ADMIN', kanri_b: 'ADMIN', kanri_c: 'ADMIN', ope_a: 'OPERATOR', ope_b: 'OPERATOR', etsuran: 'VIEWER' };
type People = Record<Name, ApiClient>;

/** Background の利用者を作ってログインする。without に挙げた人は作らない（「管理者Cは削除されている」など） */
async function background(without: Name[] = []): Promise<People> {
  const out = {} as People;
  for (const name of Object.keys(ROLES) as Name[]) {
    if (!without.includes(name)) out[name] = await world.api.loginAs(ROLES[name], name);
  }
  return out;
}

const idOf = (c: ApiClient) => c.user!.id;

// ---- 前提の申請（DB に直接作る） ----

const ITEMS = {
  logRetention: { label: 'ログの保存期間', rank: 1, current: '90' },
  battWarn: { label: 'バッテリー警告のしきい値', rank: 2, current: '30' },
  battMin: { label: '割り当てない残量（充電に戻る基準）', rank: 2, current: '20' },
  maxSpeed: { label: '最高速度', rank: 3, current: '0.40' },
} as const;
type ItemKey = keyof typeof ITEMS;

interface GivenReview {
  by: ApiClient;
  decision: ReviewDecision;
  comment?: string;
  at?: Date;
}

/** 申請者 by が key を value にする申請を、その状態で作る（回答も付ける）。at は申請した日時、direct は直接の変更の記録 */
async function givenRequest(by: ApiClient, key: ItemKey, value: string, status: ChangeRequestStatus, reviews: GivenReview[] = [], opts: { at?: Date; direct?: boolean } = {}) {
  const item = ITEMS[key];
  const data: Prisma.SettingChangeRequestUncheckedCreateInput = {
    settingKey: key,
    settingLabel: item.label,
    rank: item.rank,
    currentValue: item.current,
    requestedValue: value,
    reason: '前提の申請',
    effect: item.rank >= 2 ? '前提の効果' : null,
    safetyRule: item.rank === 3 ? '前提のルール案' : null,
    pledgedAt: item.rank === 3 ? new Date() : null,
    pledges: item.rank === 3 ? PLEDGES : [],
    status,
    requestedByUserId: idOf(by),
    requestedByName: by.user!.username,
    ...(status === ChangeRequestStatus.APPLIED ? { appliedValue: value, appliedByName: 'kanri_b', appliedAt: new Date() } : {}),
    ...(opts.at ? { createdAt: opts.at } : {}),
    ...(opts.direct ? { direct: true, appliedByName: by.user!.username, signature: by.user!.username } : {}),
  };
  const r = await testDb().settingChangeRequest.create({ data });
  for (const v of reviews) {
    await testDb().settingChangeReview.create({
      data: { requestId: r.id, userId: idOf(v.by), reviewerName: v.by.user!.username, decision: v.decision, comment: v.comment ?? null, ...(v.at ? { createdAt: v.at } : {}) },
    });
  }
  return r.id;
}

const approve = (by: ApiClient, at?: Date): GivenReview => ({ by, decision: ReviewDecision.APPROVE, at });

// ---- 結果を読む ----

const requestCount = () => testDb().settingChangeRequest.count();
const loadRequest = (id: string) => testDb().settingChangeRequest.findUniqueOrThrow({ where: { id }, include: { reviews: { orderBy: { createdAt: 'asc' } } } });
const reviewsOf = async (id: string) => (await loadRequest(id)).reviews.map((v) => ({ by: v.reviewerName, decision: v.decision, comment: v.comment }));

/** 今の設定の値（GET /api/settings。だれが見ても同じ） */
async function valueOf(as: ApiClient, key: ItemKey): Promise<string> {
  const res = await as.get<{ values: Record<string, string> }>('/settings');
  expect(res.status).toBe(200);
  return res.body.values[key];
}

const expectError = (res: ApiResponse, status: number, error: string) => expect({ status: res.status, body: res.body }).toEqual({ status, body: { error } });

// ---- 操作 ----

const submit = (as: ApiClient, body: { key: ItemKey; value: string; reason?: string; effect?: string; safetyRule?: string; pledges?: string[] }) =>
  as.post<{ id: string }>('/change-requests', body);
const review = (as: ApiClient, id: string, decision: 'APPROVE' | 'REJECT', comment = '') => as.post(`/change-requests/${id}/review`, { decision, comment });
const withdraw = (as: ApiClient, id: string) => as.post(`/change-requests/${id}/withdraw`);

/** L3 の申請に要るものをそろえた本文 */
const l3Body = (value = '0.30') => ({ key: 'maxSpeed' as const, value, reason: '通路が狭い', effect: '接触の危険が減る', safetyRule: '通路では 0.30 m/s まで', pledges: PLEDGES });

const between = (at: Date | null, before: Date, after: Date) => {
  expect(at).not.toBeNull();
  expect(at!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(at!.getTime()).toBeLessThanOrEqual(after.getTime());
};

// =====================================================================
// Rule: 管理者・オペレーターは、理由を付けて設定の変更を申請できる
// =====================================================================

test.each([
  { who: 'ope_a', key: 'logRetention', value: '120', body: { reason: '監査のため' }, effect: null },
  { who: 'ope_a', key: 'battWarn', value: '35', body: { reason: '早めに気づきたい', effect: '電池切れで止まる車両が減る' }, effect: '電池切れで止まる車両が減る' },
  { who: 'kanri_a', key: 'logRetention', value: '120', body: { reason: '監査のため' }, effect: null },
] as const)('SETTINGS-001 $who が $key を申請したら、承認待ちの申請を作り、設定の値はまだ変えない', async ({ who, key, value, body, effect }) => {
  const p = await background();
  const screen = await world.openScreen(p.etsuran);

  const before = new Date();
  const res = await submit(p[who], { key, value, ...body });
  const after = new Date();

  expect(res.status).toBe(201);
  // 承認待ちの申請が1つ保存される
  const rows = await testDb().settingChangeRequest.findMany();
  expect(rows).toHaveLength(1);
  const r = rows[0];
  expect(r.status).toBe(ChangeRequestStatus.PENDING);
  // 申請したときの値・希望する値・理由・効果・申請者・申請した日時が残る
  expect({ currentValue: r.currentValue, requestedValue: r.requestedValue, reason: r.reason, effect: r.effect, requestedByName: r.requestedByName }).toEqual({
    currentValue: ITEMS[key].current,
    requestedValue: value,
    reason: body.reason,
    effect,
    requestedByName: who,
  });
  between(r.createdAt, before, after);
  // 設定の値はまだ変えない
  expect(await valueOf(p.etsuran, key)).toBe(ITEMS[key].current);
  // 申請が変わったことが、ログインしている全員の端末に知らされる
  await screen.waitForEvent('change-requests:changed');
});

test('SETTINGS-071 L3 の項目を、誓約の3項目すべてに同意して申請したら、誓約した日時と誓約の文を残し、設定の値はまだ変えない', async () => {
  const p = await background();
  const screen = await world.openScreen(p.kanri_b);

  const before = new Date();
  const res = await submit(p.ope_a, l3Body());
  const after = new Date();

  expect(res.status).toBe(201);
  const rows = await testDb().settingChangeRequest.findMany();
  expect(rows).toHaveLength(1);
  const r = rows[0];
  expect(r.status).toBe(ChangeRequestStatus.PENDING);
  expect({ currentValue: r.currentValue, requestedValue: r.requestedValue, reason: r.reason, effect: r.effect, safetyRule: r.safetyRule, requestedByName: r.requestedByName }).toEqual({
    currentValue: '0.40',
    requestedValue: '0.30',
    reason: '通路が狭い',
    effect: '接触の危険が減る',
    safetyRule: '通路では 0.30 m/s まで',
    requestedByName: 'ope_a',
  });
  between(r.createdAt, before, after);
  // 誓約した日時と、同意した誓約の3項目の文が残る
  between(r.pledgedAt, before, after);
  expect(r.pledges).toEqual(PLEDGES);
  expect(await valueOf(p.ope_a, 'maxSpeed')).toBe('0.40');
  await screen.waitForEvent('change-requests:changed');
});

test.each([
  { key: 'logRetention', value: '120', body: { reason: '' }, error: '理由を入力してください' },
  { key: 'logRetention', value: '120', body: { reason: '   ' }, error: '理由を入力してください' },
  { key: 'battWarn', value: '35', body: { reason: '早めに気づきたい', effect: '' }, error: '変更による効果を入力してください' },
  { key: 'maxSpeed', value: '0.30', body: { ...l3Body(), safetyRule: '' }, error: '安全に関するルール案を入力してください' },
  { key: 'maxSpeed', value: '0.30', body: { ...l3Body(), pledges: PLEDGES.slice(0, 2) }, error: '誓約の3項目すべてに同意してください' },
  { key: 'logRetention', value: '90', body: { reason: '監査のため' }, error: '現在の値と同じです' },
] as const)('SETTINGS-002 $error のときは申請を断り、申請は増えない', async ({ key, value, body, error }) => {
  const p = await background();
  const res = await submit(p.ope_a, { ...body, key, value });
  expectError(res, 400, error);
  expect(await requestCount()).toBe(0);
});

test.each(['reason', 'effect', 'safetyRule'] as const)('SETTINGS-094 申請の %s が、前後の空白を除いて 501 文字なら、申請を断り、申請は増えない', async (field) => {
  const p = await background();
  const res = await submit(p.ope_a, { ...l3Body(), [field]: `  ${'あ'.repeat(501)}  ` });
  expectError(res, 400, TOO_LONG);
  expect(await requestCount()).toBe(0);
});

test('SETTINGS-095 申請の理由・効果・安全のルール案が、前後の空白を除いてちょうど 500 文字なら、申請を受け付け、そのまま残す', async () => {
  const p = await background();
  const text = 'あ'.repeat(500);
  const res = await submit(p.ope_a, { ...l3Body(), reason: `  ${text}  `, effect: ` ${text}`, safetyRule: `${text} ` });
  expect(res.status).toBe(201);
  const rows = await testDb().settingChangeRequest.findMany();
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe(ChangeRequestStatus.PENDING);
  expect({ reason: rows[0].reason, effect: rows[0].effect, safetyRule: rows[0].safetyRule }).toEqual({ reason: text, effect: text, safetyRule: text });
});

test.each([
  ['承認待ち', ChangeRequestStatus.PENDING],
  ['変更待ち', ChangeRequestStatus.APPROVED],
] as const)('SETTINGS-003 同じ項目に%sの申請があれば、新しい申請を断り、申請は増えない', async (_label, status) => {
  const p = await background();
  await givenRequest(p.ope_a, 'battWarn', '40', status, status === ChangeRequestStatus.APPROVED ? [approve(p.kanri_b)] : []);
  const res = await submit(p.ope_b, { key: 'battWarn', value: '35', reason: '早めに気づきたい', effect: '電池切れで止まる車両が減る' });
  expectError(res, 409, OPEN_EXISTS);
  expect(await requestCount()).toBe(1);
});

test.each([
  ['不承認', ChangeRequestStatus.REJECTED],
  ['取り下げ済み', ChangeRequestStatus.WITHDRAWN],
  ['変更済み', ChangeRequestStatus.APPLIED],
] as const)('SETTINGS-083 同じ項目の申請が%sになったあとは、新しい申請を受け付ける', async (_label, status) => {
  const p = await background();
  await givenRequest(p.ope_a, 'battWarn', '40', status);
  const res = await submit(p.ope_b, { key: 'battWarn', value: '35', reason: '早めに気づきたい', effect: '電池切れで止まる車両が減る' });
  expect(res.status).toBe(201);
  expect(await testDb().settingChangeRequest.count({ where: { status: ChangeRequestStatus.PENDING } })).toBe(1);
  expect(await requestCount()).toBe(2);
});

test.each([
  { who: 'etsuran', given: null, op: '申請する' },
  { who: 'etsuran', given: ChangeRequestStatus.PENDING, op: '取り下げる' },
  { who: 'etsuran', given: ChangeRequestStatus.PENDING, op: '承認する' },
  { who: 'etsuran', given: ChangeRequestStatus.PENDING, op: '不承認にする' },
  { who: 'etsuran', given: ChangeRequestStatus.APPROVED, op: '反映する' },
  { who: 'etsuran', given: null, op: '直接変える' },
  { who: 'ope_b', given: ChangeRequestStatus.APPROVED, op: '反映する' },
] as const)('SETTINGS-004 $who が$opなら、運行管理システムは断り、申請も設定の値も変わらない', async ({ who, given, op }) => {
  const p = await background();
  const id = given ? await givenRequest(p.ope_a, 'logRetention', '120', given, given === ChangeRequestStatus.APPROVED ? [approve(p.kanri_b)] : []) : null;
  const count = await requestCount();
  const as = p[who];

  const res =
    op === '申請する'
      ? await submit(as, { key: 'logRetention', value: '120', reason: '監査のため' })
      : op === '取り下げる'
        ? await withdraw(as, id!)
        : op === '承認する'
          ? await review(as, id!, 'APPROVE')
          : op === '不承認にする'
            ? await review(as, id!, 'REJECT', '不要')
            : op === '反映する'
              ? await as.post(`/change-requests/${id}/apply`, { signature: TEST_PASSWORD })
              : await as.post('/settings/direct', { key: 'logRetention', value: '120', reason: '監査のため', signature: TEST_PASSWORD });

  expectError(res, 403, FORBIDDEN);
  // 申請は増えない・申請の状態は変わらない・ログの保存期間は 90 のまま
  expect(await requestCount()).toBe(count);
  if (id) expect((await loadRequest(id)).status).toBe(given);
  expect(await valueOf(p.kanri_a, 'logRetention')).toBe('90');
});

test('SETTINGS-085 承認待ちの申請を持ったオペレーターが閲覧者に変えられたら、本人は取り下げられず、申請は承認待ちのまま残り、管理者は不承認にできる', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  // そのあと管理者AがオペレーターAの役割を閲覧者に変えた
  expect((await p.kanri_a.patch(`/users/${idOf(p.ope_a)}`, { role: 'VIEWER' })).status).toBe(200);
  const nowViewer = await world.api.loginAs('VIEWER', 'ope_a');
  expect(nowViewer.user!.role).toBe('VIEWER');

  expectError(await withdraw(nowViewer, id), 403, FORBIDDEN);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  // 管理者Bは、その申請を理由を付けて不承認にできる
  expect((await review(p.kanri_b, id, 'REJECT', '役割が変わったため')).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.REJECTED);
});

// =====================================================================
// Rule: 申請した人を除いた管理者が、要る承認の数より少なければ、申請を断る
// =====================================================================

test.each([
  { admins: ['kanri_a', 'kanri_b'], who: 'kanri_a', body: l3Body(), needed: 2 },
  { admins: ['kanri_a'], who: 'ope_a', body: l3Body(), needed: 2 },
  { admins: ['kanri_a'], who: 'kanri_a', body: { key: 'logRetention', value: '120', reason: '監査のため' }, needed: 1 },
] as const)('SETTINGS-078 管理者が $admins で $who が申請したら、承認できる管理者が足りないので断り、申請は増えない', async ({ admins, who, body, needed }) => {
  const removed = (['kanri_a', 'kanri_b', 'kanri_c'] as const).filter((n) => !(admins as readonly string[]).includes(n));
  const p = await background(removed);
  const res = await submit(p[who], body);
  expectError(res, 409, `承認できる管理者が足りないため、申請できません（この項目は、申請した人以外の管理者 ${needed} 人の承認が要ります）`);
  expect(await requestCount()).toBe(0);
});

test('SETTINGS-079 管理者が2人でも、オペレーターが L3 を申請したら、承認待ちの申請を作る', async () => {
  const p = await background(['kanri_c']);
  const res = await submit(p.ope_a, l3Body());
  expect(res.status).toBe(201);
  const rows = await testDb().settingChangeRequest.findMany();
  expect(rows.map((r) => r.status)).toEqual([ChangeRequestStatus.PENDING]);
  expect(await valueOf(p.ope_a, 'maxSpeed')).toBe('0.40');
});

// =====================================================================
// Rule: 申請者以外の管理者が審査する
// =====================================================================

test.each([
  { key: 'logRetention', value: '120', approvers: ['kanri_a'] },
  { key: 'battWarn', value: '35', approvers: ['kanri_a'] },
  { key: 'maxSpeed', value: '0.30', approvers: ['kanri_a', 'kanri_b'] },
  { key: 'maxSpeed', value: '0.30', approvers: ['kanri_c', 'kanri_b'] },
] as const)('SETTINGS-010 $key の申請は $approvers の承認で変更待ちにし、設定の値はまだ変えない', async ({ key, value, approvers }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, key, value, ChangeRequestStatus.PENDING);
  const screen = await world.openScreen(p.etsuran);

  for (const name of approvers) expect((await review(p[name], id, 'APPROVE')).status).toBe(200);

  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.APPROVED);
  // 承認した順に回答が残る
  expect(r.reviews.map((v) => ({ by: v.reviewerName, decision: v.decision }))).toEqual(approvers.map((by) => ({ by, decision: ReviewDecision.APPROVE })));
  expect(await valueOf(p.etsuran, key)).toBe(ITEMS[key].current);
  await screen.waitForEvent('change-requests:changed');
});

test('SETTINGS-011 危険度 L3 の申請に承認が1人だけなら、承認待ちのままにし、設定の値は変えない', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING);
  const screen = await world.openScreen(p.etsuran);

  const before = new Date();
  expect((await review(p.kanri_a, id, 'APPROVE')).status).toBe(200);
  const after = new Date();

  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.PENDING);
  expect(r.reviews.map((v) => ({ by: v.reviewerName, decision: v.decision }))).toEqual([{ by: 'kanri_a', decision: ReviewDecision.APPROVE }]);
  between(r.reviews[0].createdAt, before, after);
  expect(await valueOf(p.etsuran, 'maxSpeed')).toBe('0.40');
  await screen.waitForEvent('change-requests:changed');
});

test.each([
  { key: 'logRetention', value: '120', approvedBy: null, rejecter: 'kanri_a' },
  { key: 'maxSpeed', value: '0.30', approvedBy: 'kanri_a', rejecter: 'kanri_b' },
] as const)('SETTINGS-012 $key の申請を $rejecter が理由を付けて不承認にしたら、不承認にし、それまでの回答も残し、設定の値は変えない', async ({ key, value, approvedBy, rejecter }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, key, value, ChangeRequestStatus.PENDING, approvedBy ? [approve(p[approvedBy], new Date(Date.now() - 60_000))] : []);
  const screen = await world.openScreen(p.etsuran);

  expect((await review(p[rejecter], id, 'REJECT', '現場の確認がまだ')).status).toBe(200);

  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.REJECTED);
  expect(await reviewsOf(id)).toEqual([
    ...(approvedBy ? [{ by: approvedBy, decision: ReviewDecision.APPROVE, comment: null }] : []),
    { by: rejecter, decision: ReviewDecision.REJECT, comment: '現場の確認がまだ' },
  ]);
  expect(await valueOf(p.etsuran, key)).toBe(ITEMS[key].current);
  await screen.waitForEvent('change-requests:changed');
});

test.each([
  { reason: '', error: '不承認の理由を入力してください' },
  { reason: '   ', error: '不承認の理由を入力してください' },
  { reason: `  ${'あ'.repeat(501)}  `, error: TOO_LONG },
])('SETTINGS-072 不承認の理由が「$reason」なら断り、申請は承認待ちのまま何も変わらない', async ({ reason, error }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expectError(await review(p.kanri_a, id, 'REJECT', reason), 400, error);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  expect(await reviewsOf(id)).toEqual([]);
});

test('SETTINGS-093 承認なら、添える言葉が空でも受け付ける', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expect((await review(p.kanri_a, id, 'APPROVE', '')).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.APPROVED);
  expect(await reviewsOf(id)).toEqual([{ by: 'kanri_a', decision: ReviewDecision.APPROVE, comment: null }]);
});

test('SETTINGS-096 承認に添える言葉が、前後の空白を除いて 501 文字なら、承認を断り、申請は承認待ちのまま何も変わらない', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expectError(await review(p.kanri_a, id, 'APPROVE', ` ${'あ'.repeat(501)} `), 400, TOO_LONG);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  expect(await reviewsOf(id)).toEqual([]);
});

test.each([
  { case: '管理者Aの申請を管理者Aが承認する', decision: 'APPROVE' },
  { case: '管理者Aの申請を管理者Aが不承認にする', decision: 'REJECT' },
  { case: 'オペレーターのときの申請を、管理者になった ope_a が承認する', decision: 'APPROVE' },
  { case: '管理者Aの申請を、kanri_a2 に名前を変えられた管理者Aが承認する', decision: 'APPROVE' },
] as const)('SETTINGS-013 $case なら、運行管理システムは断り、申請は何も変わらない', async ({ case: c, decision }) => {
  const p = await background();
  let reviewer: ApiClient;
  let id: string;
  if (c.startsWith('オペレーター')) {
    id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
    // そのあと管理者Aがオペレーターの ope_a の役割を管理者に変えた
    expect((await p.kanri_a.patch(`/users/${idOf(p.ope_a)}`, { role: 'ADMIN' })).status).toBe(200);
    reviewer = await world.api.loginAs('ADMIN', 'ope_a');
  } else if (c.includes('名前を変えられた')) {
    id = await givenRequest(p.kanri_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
    // そのあと管理者Bが kanri_a の名前を kanri_a2 に変えた
    expect((await p.kanri_b.patch(`/users/${idOf(p.kanri_a)}`, { username: 'kanri_a2' })).status).toBe(200);
    reviewer = await world.api.loginAs('ADMIN', 'kanri_a2');
    expect(reviewer.user!.id).toBe(idOf(p.kanri_a));
  } else {
    id = await givenRequest(p.kanri_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
    reviewer = p.kanri_a;
  }

  expectError(await review(reviewer, id, decision, decision === 'REJECT' ? 'やはり不要' : ''), 403, '自分の申請は承認・不承認できません');
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  expect(await reviewsOf(id)).toEqual([]);
});

test.each([
  ['変更待ち', ChangeRequestStatus.APPROVED, 'APPROVE'],
  ['不承認', ChangeRequestStatus.REJECTED, 'APPROVE'],
  ['不承認', ChangeRequestStatus.REJECTED, 'REJECT'],
  ['取り下げ済み', ChangeRequestStatus.WITHDRAWN, 'APPROVE'],
  ['取り下げ済み', ChangeRequestStatus.WITHDRAWN, 'REJECT'],
  ['変更済み', ChangeRequestStatus.APPLIED, 'APPROVE'],
  ['変更済み', ChangeRequestStatus.APPLIED, 'REJECT'],
] as const)('SETTINGS-014 %s の申請を %s しようとしたら、断り、申請は何も変わらない', async (_label, status, decision) => {
  const p = await background();
  const given = status === ChangeRequestStatus.APPROVED || status === ChangeRequestStatus.APPLIED ? [approve(p.kanri_b)] : [];
  const id = await givenRequest(p.ope_a, 'logRetention', '120', status, given);
  expectError(await review(p.kanri_c, id, decision, decision === 'REJECT' ? 'やはり不要' : ''), 409, NOT_PENDING);
  expect((await loadRequest(id)).status).toBe(status);
  expect((await reviewsOf(id)).length).toBe(given.length);
});

test.each([
  ['もう一度承認する', 'APPROVE'],
  ['不承認にする', 'REJECT'],
] as const)('SETTINGS-015 承認した管理者が、同じ申請を%sと、断り、回答は最初の1つのままにする', async (_label, decision) => {
  const p = await background();
  const at = new Date(Date.now() - 60_000);
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING, [approve(p.kanri_b, at)]);
  expectError(await review(p.kanri_b, id, decision, decision === 'REJECT' ? '現場の確認がまだ' : ''), 409, 'この申請にはすでに回答しています');
  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.PENDING);
  expect(r.reviews.map((v) => ({ by: v.reviewerName, decision: v.decision, at: v.createdAt.getTime() }))).toEqual([{ by: 'kanri_b', decision: ReviewDecision.APPROVE, at: at.getTime() }]);
});

test.each([
  ['承認する', 'APPROVE'],
  ['不承認にする', 'REJECT'],
] as const)('SETTINGS-016 オペレーターが申請を%sと、運行管理システムは断り、申請は何も変わらない', async (_label, decision) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expectError(await review(p.ope_b, id, decision, decision === 'REJECT' ? 'やはり不要' : ''), 403, FORBIDDEN);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  expect(await reviewsOf(id)).toEqual([]);
});

// =====================================================================
// Rule: 申請の一覧は、管理者はすべて、ほかの人は自分の申請だけ見られる
// =====================================================================

test('SETTINGS-040 オペレーターが申請の一覧を見たら、自分の申請だけを示し、ほかの人の申請は示さない', async () => {
  const p = await background();
  await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  await givenRequest(p.ope_b, 'battWarn', '35', ChangeRequestStatus.PENDING);
  const res = await p.ope_a.get<{ settingKey: string; requestedByName: string }[]>('/change-requests');
  expect(res.status).toBe(200);
  expect(res.body.map((r) => ({ key: r.settingKey, by: r.requestedByName }))).toEqual([{ key: 'logRetention', by: 'ope_a' }]);
});

// =====================================================================
// Rule: 申請者は、処理中（承認待ち・変更待ち）のあいだだけ取り下げられる
// =====================================================================

const NOT_OPEN = '承認待ち・変更待ちの申請だけ取り下げられます';
const NOT_APPROVED = '必要な承認が済んだ申請だけ変更できます';
const ALREADY_APPLIED = 'この申請は変更済みです';
const OPEN_FOR_DIRECT = 'この項目には処理中の申請があります。先に申請を処理してください';

const apply = (as: ApiClient, id: string, signature: string = TEST_PASSWORD) => as.post(`/change-requests/${id}/apply`, { signature });
const direct = (as: ApiClient, body: { key: ItemKey; value: string; reason?: string; signature?: string }) =>
  as.post('/settings/direct', { signature: TEST_PASSWORD, ...body });

/** その項目を最後に変えた人と日時（system_settings。まだ保存されていなければ null） */
const DB_KEYS: Record<ItemKey, string> = { logRetention: 'ops.log_retention_days', battWarn: 'ops.batt_warn', battMin: 'ops.batt_min', maxSpeed: 'agv.max_speed_mps' };
const lastChangeOf = async (key: ItemKey) => {
  const row = await testDb().systemSetting.findUnique({ where: { key: DB_KEYS[key] } });
  return row ? { by: row.updatedByUserId, at: row.updatedAt.getTime(), value: row.value } : null;
};

test.each([
  { key: 'logRetention', value: '120', given: 'none', kept: [] },
  { key: 'maxSpeed', value: '0.30', given: 'kanri_a', kept: [{ by: 'kanri_a', decision: ReviewDecision.APPROVE, comment: null }] },
] as const)('SETTINGS-020 申請者が承認待ちの $key の申請を取り下げたら、取り下げ済みにし、取り下げた日時とそれまでの回答を残し、設定の値は変えない', async ({ key, value, given, kept }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, key, value, ChangeRequestStatus.PENDING, given === 'kanri_a' ? [approve(p.kanri_a, new Date(Date.now() - 60_000))] : []);
  const screen = await world.openScreen(p.etsuran);

  const before = new Date();
  expect((await withdraw(p.ope_a, id)).status).toBe(200);
  const after = new Date();

  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.WITHDRAWN);
  between(r.withdrawnAt, before, after);
  expect(await reviewsOf(id)).toEqual(kept);
  expect(await valueOf(p.kanri_a, key)).toBe(ITEMS[key].current);
  await screen.waitForEvent('change-requests:changed');
});

test.each([
  ['不承認', ChangeRequestStatus.REJECTED],
  ['取り下げ済み', ChangeRequestStatus.WITHDRAWN],
  ['変更済み', ChangeRequestStatus.APPLIED],
] as const)('SETTINGS-021 %s の申請を取り下げようとしたら、運行管理システムは断り、申請は何も変わらない', async (_label, status) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', status, status === ChangeRequestStatus.APPLIED ? [approve(p.kanri_b)] : []);
  expectError(await withdraw(p.ope_a, id), 409, NOT_OPEN);
  const r = await loadRequest(id);
  expect(r.status).toBe(status);
  expect(r.withdrawnAt).toBeNull();
});

test.each([['ope_b'], ['kanri_a']] as const)('SETTINGS-022 %s がほかの人の申請を取り下げようとしたら、運行管理システムは断り、申請は何も変わらない', async (who) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expectError(await withdraw(p[who], id), 403, '自分の申請だけ取り下げられます');
  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.PENDING);
  expect(r.withdrawnAt).toBeNull();
});

// =====================================================================
// Rule: 変更待ちの申請は、承認した管理者がサイン（自分のパスワードを入れ直すこと）を付けて反映する
// =====================================================================

test.each([
  { key: 'logRetention', value: '120', approvers: ['kanri_b'], by: 'kanri_b' },
  { key: 'maxSpeed', value: '0.30', approvers: ['kanri_a', 'kanri_b'], by: 'kanri_a' },
] as const)('SETTINGS-030 承認した $by がサイン（自分のパスワード）を付けて $key の申請を反映したら、設定の値を変え、申請を変更済みにし、全員の端末で表示を切り替える', async ({ key, value, approvers, by }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, key, value, ChangeRequestStatus.APPROVED, approvers.map((n, i) => approve(p[n], new Date(Date.now() - (approvers.length - i) * 60_000))));
  const screen = await world.openScreen(p.etsuran);

  const before = new Date();
  expect((await apply(p[by], id)).status).toBe(200);
  const after = new Date();

  // 設定の値と、最後に変えた人・日時
  expect(await valueOf(p.kanri_c, key)).toBe(value);
  const last = await lastChangeOf(key);
  expect(last?.by).toBe(idOf(p[by]));
  between(new Date(last!.at), before, after);
  // 申請は変更済みで、反映した値・人・日時が残る
  const r = await loadRequest(id);
  expect({ status: r.status, appliedValue: r.appliedValue, appliedByName: r.appliedByName, signature: r.signature }).toEqual({
    status: ChangeRequestStatus.APPLIED,
    appliedValue: value,
    appliedByName: by,
    signature: by,
  });
  between(r.appliedAt, before, after);
  // 入れ直したパスワードは、申請にも、どの記録にも残らない
  const text = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x));
  expect(text(r)).not.toContain(TEST_PASSWORD);
  expect(JSON.stringify(await testDb().systemSetting.findMany())).not.toContain(TEST_PASSWORD);
  // ログインしている全員の端末で表示が切り替わり、申請が変わったことが知らされる
  await screen.waitForEvent<{ values: Record<string, string> }>('settings:changed', (e) => e.values[key] === value);
  await screen.waitForEvent('change-requests:changed');
  // あとからログインした人にも、新しい値が示される
  expect(await valueOf(await world.api.loginAs('VIEWER', 'etsuran_late'), key)).toBe(value);
});

test('SETTINGS-030 自動割り当てが ON なら、申請を反映したら、見回りを待たずに割り当てをやり直す', async () => {
  const p = await background();
  await givenSetting('dispatch.auto_enabled', 'ON');
  await givenVehicle({ id: 'P-apply' });
  await givenTask({ id: 'X-P-apply', title: 'タスクX', startLocation: 'Dock-A', targetLocation: 'Dock-B' });
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  expect((await apply(p.kanri_b, id)).status).toBe(200);
  await world.vehicles.waitForCommand('P-apply', (c) => c.type === 'TASK_ASSIGN' && c.taskId === 'X-P-apply');
});

test.each([
  { label: '承認待ち', key: 'logRetention', value: '120', status: ChangeRequestStatus.PENDING, approvedByA: false },
  { label: '承認待ちで、管理者Aだけが承認している', key: 'maxSpeed', value: '0.30', status: ChangeRequestStatus.PENDING, approvedByA: true },
  { label: '不承認', key: 'logRetention', value: '120', status: ChangeRequestStatus.REJECTED, approvedByA: false },
  { label: '取り下げ済み', key: 'logRetention', value: '120', status: ChangeRequestStatus.WITHDRAWN, approvedByA: false },
] as const)('SETTINGS-031 $label の申請を反映しようとしたら、運行管理システムは断り、設定の値は変わらない', async ({ key, value, status, approvedByA }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, key, value, status, approvedByA ? [approve(p.kanri_a)] : []);
  expectError(await apply(p.kanri_a, id), 409, NOT_APPROVED);
  const r = await loadRequest(id);
  expect({ status: r.status, appliedAt: r.appliedAt }).toEqual({ status, appliedAt: null });
  expect(await valueOf(p.kanri_a, key)).toBe(ITEMS[key].current);
  expect(await lastChangeOf(key)).toBeNull();
});

test.each([
  { label: '承認していない管理者Cが、自分の正しいパスワードをサインにして', who: 'kanri_c', signature: TEST_PASSWORD, status: 403, error: 'この申請を承認した管理者だけが変更できます' },
  { label: '管理者Bが、サインのパスワードを間違えて', who: 'kanri_b', signature: 'wrong-password', status: 400, error: 'パスワードが違います' },
  { label: '管理者Bが、サインのパスワードを空にして', who: 'kanri_b', signature: '', status: 400, error: 'パスワードを入力してください' },
] as const)('SETTINGS-032 $label反映したら、運行管理システムは反映を断り、設定の値は変わらない', async ({ who, signature, status, error }) => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  expectError(await apply(p[who], id, signature), status, error);
  const r = await loadRequest(id);
  expect({ status: r.status, appliedAt: r.appliedAt }).toEqual({ status: ChangeRequestStatus.APPROVED, appliedAt: null });
  expect(await valueOf(p.kanri_a, 'logRetention')).toBe('90');
  expect(await lastChangeOf('logRetention')).toBeNull();
});

test.each([['理由を付けて不承認にする'], ['申請者が取り下げる']] as const)(
  'SETTINGS-070 申請のあとに「バッテリー警告」が直接変えられ、希望する「割り当てない電池残量」が決まりに合わなくなったら、反映を断り、そのあと%sことができる',
  async (afterwards) => {
    const p = await background();
    const id = await givenRequest(p.ope_a, 'battMin', '28', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
    // そのあと管理者Aが「バッテリー警告」を 30 から 25 に直接変えた
    expect((await direct(p.kanri_a, { key: 'battWarn', value: '25', reason: '繁忙期のため' })).status).toBe(201);
    const battMinBefore = await lastChangeOf('battMin');

    expectError(await apply(p.kanri_b, id), 409, '「割り当てない電池残量」は「バッテリー警告」より小さくしてください（申請のあとに条件が変わりました）');
    const r = await loadRequest(id);
    expect({ status: r.status, appliedAt: r.appliedAt }).toEqual({ status: ChangeRequestStatus.APPROVED, appliedAt: null });
    expect(await valueOf(p.kanri_a, 'battMin')).toBe('20');
    expect(await lastChangeOf('battMin')).toEqual(battMinBefore);

    // 管理者Bは理由を付けて不承認にでき、オペレーターAは取り下げられる（SETTINGS-110・111）
    if (afterwards === '理由を付けて不承認にする') {
      expect((await review(p.kanri_b, id, 'REJECT', '条件が変わった')).status).toBe(200);
      expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.REJECTED);
    } else {
      expect((await withdraw(p.ope_a, id)).status).toBe(200);
      expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.WITHDRAWN);
    }
  },
);

test('SETTINGS-073 変更済みの申請を、同じ管理者がもう一度反映しようとしたら、運行管理システムは断り、1回目の記録をそのまま残す', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  expect((await apply(p.kanri_b, id)).status).toBe(200);
  const first = await loadRequest(id);
  const firstChange = await lastChangeOf('logRetention');
  const screen = await world.openScreen(p.etsuran);

  expectError(await apply(p.kanri_b, id), 409, ALREADY_APPLIED);

  expect(await valueOf(p.kanri_a, 'logRetention')).toBe('120');
  expect(await lastChangeOf('logRetention')).toEqual(firstChange);
  const r = await loadRequest(id);
  expect({ appliedByName: r.appliedByName, appliedAt: r.appliedAt }).toEqual({ appliedByName: 'kanri_b', appliedAt: first.appliedAt });
  // 「変更済み」の知らせは、もう一度は出ない（断ったあとに、知らせが何も届いていない）
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(screen.eventsNamed('settings:changed')).toEqual([]);
  expect(screen.eventsNamed('change-requests:changed')).toEqual([]);
});

// =====================================================================
// Rule: 変更待ちの申請は、反映せずに終わらせることもできる
// =====================================================================

test('SETTINGS-110 申請者が変更待ちの自分の申請を取り下げたら、取り下げ済みにし、それまでの回答を残し、設定の値は変えず、その項目はまた申請も直接の変更もできる', async () => {
  const p = await background();
  const approvedAt = new Date(Date.now() - 60_000);
  const id = await givenRequest(p.ope_a, 'battMin', '28', ChangeRequestStatus.APPROVED, [approve(p.kanri_b, approvedAt)]);
  const screen = await world.openScreen(p.etsuran);

  const before = new Date();
  expect((await withdraw(p.ope_a, id)).status).toBe(200);
  const after = new Date();

  const r = await loadRequest(id);
  expect(r.status).toBe(ChangeRequestStatus.WITHDRAWN);
  between(r.withdrawnAt, before, after);
  expect(r.reviews.map((v) => ({ by: v.reviewerName, decision: v.decision, at: v.createdAt.getTime() }))).toEqual([{ by: 'kanri_b', decision: ReviewDecision.APPROVE, at: approvedAt.getTime() }]);
  expect(await valueOf(p.kanri_a, 'battMin')).toBe('20');
  await screen.waitForEvent('change-requests:changed');
  // 管理者Bの、反映を待つ申請の知らせは消える（画面は申請の一覧から知らせを作る。変更待ちの申請が、もう一覧に無い）
  const list = await p.kanri_b.get<{ id: string; status: string }[]>('/change-requests');
  expect(list.body.find((x) => x.id === id)?.status).toBe(ChangeRequestStatus.WITHDRAWN);
  // 「割り当てない電池残量」は、また直接の変更も申請もできる
  expect((await direct(p.kanri_a, { key: 'battMin', value: '25', reason: '繁忙期のため' })).status).toBe(201);
  expect((await submit(p.ope_b, { key: 'battMin', value: '22', reason: '電池の傷みを抑える', effect: '電池が長持ちする' })).status).toBe(201);
});

test('SETTINGS-110 L3 の「最高速度」を 0.45 にする申請を、管理者2人が画面から承認して変更待ちにしたあと、申請者が取り下げても、最高速度は 0.40 のまま', async () => {
  const p = await background();
  const admin = await world.openScreen(p.kanri_a);
  const created = await submit(p.ope_a, l3Body('0.45'));
  expect(created.status).toBe(201);
  const id = created.body.id;
  expect((await review(p.kanri_a, id, 'APPROVE')).status).toBe(200);
  expect((await review(p.kanri_b, id, 'APPROVE')).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.APPROVED);

  expect((await withdraw(p.ope_a, id)).status).toBe(200);

  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.WITHDRAWN);
  // 管理者・申請者のどちらが読んでも 0.40 で、設定が変わった知らせは一度も出ていない
  expect(await valueOf(p.kanri_a, 'maxSpeed')).toBe('0.40');
  expect(await valueOf(p.ope_a, 'maxSpeed')).toBe('0.40');
  expect(await lastChangeOf('maxSpeed')).toBeNull();
  await admin.waitForEvent('change-requests:changed');
  expect(admin.eventsNamed('settings:changed')).toEqual([]);
});

test.each([['承認した管理者B', 'kanri_b'], ['承認していない管理者C', 'kanri_c']] as const)(
  'SETTINGS-111 %s が変更待ちの申請を理由を付けて不承認にしたら、不承認にし、それまでの回答も残し、設定の値は変えない',
  async (_label, who) => {
    const p = await background();
    const approvedAt = new Date(Date.now() - 60_000);
    const id = await givenRequest(p.ope_a, 'battMin', '28', ChangeRequestStatus.APPROVED, [approve(p.kanri_b, approvedAt)]);
    const screen = await world.openScreen(p.etsuran);

    expect((await review(p[who], id, 'REJECT', '条件が変わった')).status).toBe(200);

    const r = await loadRequest(id);
    expect(r.status).toBe(ChangeRequestStatus.REJECTED);
    expect(await reviewsOf(id)).toEqual([
      { by: 'kanri_b', decision: ReviewDecision.APPROVE, comment: null },
      { by: who, decision: ReviewDecision.REJECT, comment: '条件が変わった' },
    ]);
    expect(await valueOf(p.kanri_a, 'battMin')).toBe('20');
    await screen.waitForEvent('change-requests:changed');
    // オペレーターAには、不承認になったことが、不承認にした管理者と理由を付けて示される（画面は申請の一覧から知らせを作る。SETTINGS-091 と同じ）
    const mine = await p.ope_a.get<{ id: string; status: string; reviews: { reviewerName: string; decision: string; comment: string | null }[] }[]>('/change-requests');
    const shown = mine.body.find((x) => x.id === id)!;
    expect(shown.status).toBe(ChangeRequestStatus.REJECTED);
    expect(shown.reviews.find((v) => v.decision === ReviewDecision.REJECT)).toMatchObject({ reviewerName: who, comment: '条件が変わった' });
    // 「割り当てない電池残量」は、また直接の変更も申請もできる
    expect((await direct(p.kanri_a, { key: 'battMin', value: '25', reason: '繁忙期のため' })).status).toBe(201);
    expect((await submit(p.ope_b, { key: 'battMin', value: '22', reason: '電池の傷みを抑える', effect: '電池が長持ちする' })).status).toBe(201);
  },
);

// =====================================================================
// Rule: 管理者は、L1・L2 の項目なら、申請なしで直接変えられる（サインは自分のパスワード）
// =====================================================================

test.each([
  { label: '間違えたパスワードのサイン', given: 'none', who: 'kanri_a', value: '35', reason: '', signature: 'wrong-password', status: 400, error: 'パスワードが違います' },
  { label: '空のパスワードのサイン', given: 'none', who: 'kanri_a', value: '35', reason: '', signature: '', status: 400, error: 'パスワードを入力してください' },
  { label: '今と同じ値', given: 'none', who: 'kanri_a', value: '30', reason: '', signature: TEST_PASSWORD, status: 400, error: '現在の値と同じです' },
  { label: '承認待ちの申請がある', given: 'PENDING', who: 'kanri_a', value: '35', reason: '', signature: TEST_PASSWORD, status: 409, error: OPEN_FOR_DIRECT },
  { label: '変更待ちの申請がある', given: 'APPROVED', who: 'kanri_a', value: '35', reason: '', signature: TEST_PASSWORD, status: 409, error: OPEN_FOR_DIRECT },
  { label: '理由が 501 文字', given: 'none', who: 'kanri_a', value: '35', reason: `  ${'あ'.repeat(501)}  `, signature: TEST_PASSWORD, status: 400, error: TOO_LONG },
  { label: 'オペレーターが変えようとした', given: 'none', who: 'ope_a', value: '35', reason: '', signature: TEST_PASSWORD, status: 403, error: FORBIDDEN },
] as const)('SETTINGS-075 $label なら、運行管理システムは直接の変更を断り、値も記録も変わらない', async ({ given, who, value, reason, signature, status, error }) => {
  const p = await background();
  if (given !== 'none') await givenRequest(p.ope_a, 'battWarn', '35', ChangeRequestStatus[given], given === 'APPROVED' ? [approve(p.kanri_b)] : []);
  const count = await requestCount();

  expectError(await direct(p[who], { key: 'battWarn', value, reason, signature }), status, error);

  expect(await valueOf(p.kanri_a, 'battWarn')).toBe('30');
  expect(await lastChangeOf('battWarn')).toBeNull();
  expect(await requestCount()).toBe(count);
});

test('SETTINGS-050 管理者が危険度 L2 の項目をサインを付けて直接変えたら、承認なしで値を変え、変更済みの申請として記録を残し、変えた人を除く全員に知らせる', async () => {
  const p = await background();
  const screens = {
    kanri_b: await world.openScreen(p.kanri_b),
    kanri_c: await world.openScreen(p.kanri_c),
    ope_a: await world.openScreen(p.ope_a),
    ope_b: await world.openScreen(p.ope_b),
  };
  const changer = await world.openScreen(p.kanri_a);

  const before = new Date();
  expect((await direct(p.kanri_a, { key: 'battWarn', value: '35', reason: '' })).status).toBe(201);
  const after = new Date();

  // 設定の値と、最後に変えた人
  expect(await valueOf(p.kanri_c, 'battWarn')).toBe('35');
  expect((await lastChangeOf('battWarn'))?.by).toBe(idOf(p.kanri_a));
  // 変更済みの申請が1つ記録され、直接の変更の印が付く。理由が空なら既定の文
  const records = await testDb().settingChangeRequest.findMany();
  expect(records).toHaveLength(1);
  const r = records[0];
  expect({
    status: r.status,
    direct: r.direct,
    currentValue: r.currentValue,
    requestedValue: r.requestedValue,
    reason: r.reason,
    requestedByName: r.requestedByName,
    appliedByName: r.appliedByName,
    signature: r.signature,
  }).toEqual({
    status: ChangeRequestStatus.APPLIED,
    direct: true,
    currentValue: '30',
    requestedValue: '35',
    reason: '管理者による直接の変更',
    requestedByName: 'kanri_a',
    appliedByName: 'kanri_a',
    signature: 'kanri_a',
  });
  between(r.appliedAt, before, after);
  // ログインしている全員の端末で表示が切り替わり、申請が変わったことが知らされる
  await changer.waitForEvent<{ values: Record<string, string> }>('settings:changed', (e) => e.values.battWarn === '35');
  await changer.waitForEvent('change-requests:changed');
  // 変えた人を除く全員に、項目・前の値・新しい値・変えた人を付けて知らせる（2026-12-08 に決めた）
  const expected = { kind: 'APPLIED', requestId: r.id, settingLabel: 'バッテリー警告のしきい値', before: '30', after: '35', by: 'kanri_a', comment: null };
  for (const screen of Object.values(screens)) expect(await screen.waitForEvent<NoticeBody>('notices:new')).toMatchObject(expected);
  await quiet();
  expect(changer.eventsNamed('notices:new')).toEqual([]);
  // あとで閲覧者がログインしたら、同じ知らせが示される
  const etsuran = await world.api.loginAs('VIEWER', 'etsuran');
  expect(await noticesOf(etsuran)).toEqual([expect.objectContaining(expected)]);
});

// =====================================================================
// ほぼ同時の操作（@不変）。2つの操作を同時に送り、何度か繰り返して、どの順で処理されても決まりが崩れないかを確かめる
// =====================================================================

/** 同時に送る回数（1回ごとに申請と設定の値を消して、前提から作り直す） */
const ROUNDS = 5;

/** 申請（回答も消える）と、その項目の保存した値を消す（値は既定に戻る） */
async function resetRound(keys: ItemKey[]) {
  await testDb().settingChangeRequest.deleteMany();
  await testDb().systemSetting.deleteMany({ where: { key: { in: keys.map((k) => DB_KEYS[k]) } } });
}

/** その項目の処理中（承認待ち・変更待ち）の申請 */
const openRequestsOf = (key: ItemKey) =>
  testDb().settingChangeRequest.findMany({ where: { settingKey: key, status: { in: [ChangeRequestStatus.PENDING, ChangeRequestStatus.APPROVED] } } });

const bodyOf = (res: ApiResponse) => ({ status: res.status, body: res.body as unknown });

test('SETTINGS-080 オペレーター2人がほぼ同時に同じ項目を申請しても、1つだけを承認待ちの申請にし、もう1つは断る', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['battWarn']);

    const [a, b] = await Promise.all([
      submit(p.ope_a, { key: 'battWarn', value: '35', reason: '早めに気づきたい', effect: '電池切れが減る' }),
      submit(p.ope_b, { key: 'battWarn', value: '40', reason: '早めに気づきたい', effect: '電池切れが減る' }),
    ]);

    expect(await openRequestsOf('battWarn')).toHaveLength(1);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(bodyOf(a.status === 409 ? a : b)).toEqual({ status: 409, body: { error: OPEN_EXISTS } });
  }
});

test('SETTINGS-081 管理者の直接の変更とオペレーターの申請が、同じ項目にほぼ同時に来ても、どちらかを先に処理したのと同じ結果にする', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['battWarn']);

    const [d, s] = await Promise.all([
      direct(p.kanri_a, { key: 'battWarn', value: '35', reason: '繁忙期のため' }),
      submit(p.ope_a, { key: 'battWarn', value: '40', reason: '早めに気づきたい', effect: '電池切れが減る' }),
    ]);

    expect(s.status).toBe(201);
    const open = await openRequestsOf('battWarn');
    expect(open).toHaveLength(1);
    const value = await valueOf(p.kanri_a, 'battWarn');
    if (d.status === 201) {
      // 直接の変更が先
      expect({ value, currentValue: open[0].currentValue }).toEqual({ value: '35', currentValue: '35' });
    } else {
      // 申請が先
      expect(bodyOf(d)).toEqual({ status: 409, body: { error: OPEN_FOR_DIRECT } });
      expect({ value, currentValue: open[0].currentValue }).toEqual({ value: '30', currentValue: '30' });
    }
    // 値と、承認待ちの申請の申請したときの値は食い違わない
    expect(open[0].currentValue).toBe(value);
  }
});

test('SETTINGS-087 L3 の申請を、管理者2人がほぼ同時に承認しても、2人の承認がそろった変更待ちにする', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['maxSpeed']);
    const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING);

    const [a, b] = await Promise.all([review(p.kanri_a, id, 'APPROVE'), review(p.kanri_b, id, 'APPROVE')]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.APPROVED);
    const kept = (await reviewsOf(id)).map((v) => `${v.by}:${v.decision}`).sort();
    expect(kept).toEqual(['kanri_a:APPROVE', 'kanri_b:APPROVE']);
  }
});

test('SETTINGS-088 1つの申請に、承認と不承認がほぼ同時に来ても、どちらかを先に処理したのと同じ結果にし、不承認があるのに変更待ちにはしない', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['logRetention']);
    const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);

    const [ok, ng] = await Promise.all([review(p.kanri_a, id, 'APPROVE'), review(p.kanri_b, id, 'REJECT', '現場の確認がまだ')]);

    expect(ng.status).toBe(200);
    // 「不承認」の回答がある申請は、変更待ちにならない
    expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.REJECTED);
    const kept = await reviewsOf(id);
    if (ok.status === 200) {
      // 承認が先
      expect(kept).toEqual([
        { by: 'kanri_a', decision: ReviewDecision.APPROVE, comment: null },
        { by: 'kanri_b', decision: ReviewDecision.REJECT, comment: '現場の確認がまだ' },
      ]);
    } else {
      // 不承認が先
      expect(bodyOf(ok)).toEqual({ status: 409, body: { error: NOT_PENDING } });
      expect(kept).toEqual([{ by: 'kanri_b', decision: ReviewDecision.REJECT, comment: '現場の確認がまだ' }]);
    }
  }
});

test('SETTINGS-089 申請者の取り下げと管理者の承認がほぼ同時に来ても、どちらかを先に処理したのと同じ結果にし、取り下げ済みの申請を変更待ちにはしない', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['logRetention']);
    const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);

    const [w, ok] = await Promise.all([withdraw(p.ope_a, id), review(p.kanri_a, id, 'APPROVE')]);

    expect(w.status).toBe(200);
    // 取り下げた申請は、変更待ちにならない
    expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.WITHDRAWN);
    const kept = await reviewsOf(id);
    if (ok.status === 200) {
      // 承認が先
      expect(kept).toEqual([{ by: 'kanri_a', decision: ReviewDecision.APPROVE, comment: null }]);
    } else {
      // 取り下げが先
      expect(bodyOf(ok)).toEqual({ status: 409, body: { error: NOT_PENDING } });
      expect(kept).toEqual([]);
    }
  }
});

test('SETTINGS-101 L3 の申請を承認した管理者2人が、ほぼ同時に反映しても、反映は1回だけにし、もう1人は断る', async () => {
  const p = await background();
  const screen = await world.openScreen(p.etsuran);
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['maxSpeed']);
    const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.APPROVED, [approve(p.kanri_a), approve(p.kanri_b)]);
    const seen = screen.eventsNamed('settings:changed').length;

    const [a, b] = await Promise.all([apply(p.kanri_a, id), apply(p.kanri_b, id)]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(bodyOf(a.status === 409 ? a : b)).toEqual({ status: 409, body: { error: ALREADY_APPLIED } });
    expect(await valueOf(p.kanri_a, 'maxSpeed')).toBe('0.30');
    // 反映した人は、先に反映した（断られなかった）管理者だけ
    const r = await loadRequest(id);
    expect({ status: r.status, appliedByName: r.appliedByName }).toEqual({ status: ChangeRequestStatus.APPLIED, appliedByName: a.status === 200 ? 'kanri_a' : 'kanri_b' });
    // 「変更済み」の知らせは1回だけ
    await screen.waitForEvent('settings:changed', () => screen.eventsNamed('settings:changed').length > seen);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.eventsNamed('settings:changed').length - seen).toBe(1);
  }
});

/**
 * テストの側で申請の行をロックしておき、その間に操作を送る。どの操作も、その行を待つところまで進んだのを確かめてから、ロックを外す。
 * 反映はパスワードの照らし合わせに時間がかかり、ただ同時に送るだけでは、取り下げがいつも先に終わってしまう（競合が起きない）ため
 */
async function sendWhileRequestLocked<T>(id: string, waiting: number, send: () => Promise<T>[]): Promise<T[]> {
  let sent: Promise<T>[] = [];
  await testDb().$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM setting_change_requests WHERE id = ${id} FOR UPDATE`;
      sent = send();
      await vi.waitFor(
        async () => {
          const [{ n }] = await testDb().$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (Number(n) < waiting) throw new Error(`ロックを待つ操作が ${n} 件しかありません`);
        },
        { timeout: 5000, interval: 20 },
      );
    },
    { timeout: 10_000 },
  );
  return Promise.all(sent);
}

test('SETTINGS-112 変更待ちの申請に、管理者の反映と申請者の取り下げがほぼ同時に来ても、どちらかを先に処理したのと同じ結果にし、取り下げた申請の値を設定に入れない', async () => {
  const p = await background();
  for (let round = 0; round < ROUNDS; round++) {
    await resetRound(['logRetention']);
    const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);

    // 反映と取り下げの両方が、申請の行を待つところまで進んでから、同時に動かす
    const [ap, w] = await sendWhileRequestLocked(id, 2, () => [apply(p.kanri_b, id), withdraw(p.ope_a, id)]);

    const r = await loadRequest(id);
    const value = await valueOf(p.kanri_a, 'logRetention');
    if (ap.status === 200) {
      // 反映が先
      expect(bodyOf(w)).toEqual({ status: 409, body: { error: NOT_OPEN } });
      expect({ status: r.status, value }).toEqual({ status: ChangeRequestStatus.APPLIED, value: '120' });
    } else {
      // 取り下げが先
      expect(w.status).toBe(200);
      expect(bodyOf(ap)).toEqual({ status: 409, body: { error: NOT_APPROVED } });
      expect({ status: r.status, value }).toEqual({ status: ChangeRequestStatus.WITHDRAWN, value: '90' });
    }
  }
});

// =====================================================================
// 知らせる相手と中身（SETTINGS-076・077・086・091・092・097・115〜117）
// 「ログインしている」人は画面（Socket.IO）をつなぎ、「ログインしていない」人はつながない
// =====================================================================

/** 知らせが届かないことを確かめる前に待つ時間（届くはずの知らせは、もう届いている） */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));

interface NoticeBody {
  id: string;
  kind: 'REJECTED' | 'APPLIED';
  requestId: string;
  settingKey: string;
  settingLabel: string;
  before: string;
  after: string;
  by: string;
  comment: string | null;
  createdAt: string;
}

const noticesOf = async (as: ApiClient) => {
  const res = await as.get<NoticeBody[]>('/notices');
  expect(res.status).toBe(200);
  return res.body;
};

test.each([
  { who: 'ope_a', notified: ['kanri_a', 'kanri_b', 'kanri_c'] },
  { who: 'kanri_a', notified: ['kanri_b', 'kanri_c'] },
] as const)('SETTINGS-076 $who が申請したら、申請した人を除いて、ログインしている管理者の端末に、審査を待つ申請が来たことを項目・危険度・申請者を付けて知らせる', async ({ who, notified }) => {
  const p = await background();
  const screens = {
    kanri_a: await world.openScreen(p.kanri_a),
    kanri_b: await world.openScreen(p.kanri_b),
    kanri_c: await world.openScreen(p.kanri_c),
    ope_a: await world.openScreen(p.ope_a),
  };

  const res = await submit(p[who], { key: 'logRetention', value: '120', reason: '監査のため' });
  expect(res.status).toBe(201);

  for (const name of notified) {
    expect(await screens[name].waitForEvent('change-requests:review-requested')).toEqual({ requestId: res.body.id, settingLabel: 'ログの保存期間', rank: 1, requestedByName: who });
  }
  await quiet();
  // 申請者の端末（と、管理者でないオペレーターの端末）には知らされない
  expect(screens[who].eventsNamed('change-requests:review-requested')).toEqual([]);
  expect(screens.ope_a.eventsNamed('change-requests:review-requested')).toEqual([]);
});

test('SETTINGS-077 ログインしていなかった管理者が次にログインしたら、その人が審査できる承認待ちの申請と、その人の反映を待つ変更待ちの申請を合わせた件数を見せる（自分の申請と、もう回答した申請は数えない）', async () => {
  const p = await background();
  await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  await givenRequest(p.kanri_b, 'battWarn', '35', ChangeRequestStatus.APPROVED, [approve(p.kanri_c)]);
  await givenRequest(p.ope_b, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING, [approve(p.kanri_c)]);
  await givenRequest(p.kanri_c, 'battMin', '25', ChangeRequestStatus.PENDING);

  const kanriC = await world.api.loginAs('ADMIN', 'kanri_c');
  const res = await kanriC.get<{ count: number }>('/change-requests/waiting-count');

  expect({ status: res.status, body: res.body }).toEqual({ status: 200, body: { count: 2 } });
});

test('SETTINGS-086 申請が変更待ちになったら、承認した管理者の端末に、反映を待つ申請があることを、項目と希望する値を付けて知らせ、承認していない管理者には知らせない', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING, [approve(p.kanri_a)]);
  const screens = { a: await world.openScreen(p.kanri_a), b: await world.openScreen(p.kanri_b), c: await world.openScreen(p.kanri_c) };

  expect((await review(p.kanri_b, id, 'APPROVE')).status).toBe(200);

  const expected = { requestId: id, settingKey: 'maxSpeed', settingLabel: '最高速度', requestedValue: '0.30' };
  expect(await screens.a.waitForEvent('change-requests:apply-requested')).toEqual(expected);
  expect(await screens.b.waitForEvent('change-requests:apply-requested')).toEqual(expected);
  await quiet();
  expect(screens.c.eventsNamed('change-requests:apply-requested')).toEqual([]);
});

// 「お知らせ」を受け取らない設定は、端末の表示の設定（画面だけが持つ）。運行管理システムは設定にかかわらず送り、画面が設定にかかわらず示す
test('SETTINGS-091 申請が不承認になったら、申請者の端末に、項目・不承認にした管理者・理由を付けて知らせる', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING);
  const screen = await world.openScreen(p.ope_a);
  const others = await world.openScreen(p.ope_b);

  expect((await review(p.kanri_b, id, 'REJECT', '現場の確認がまだ')).status).toBe(200);

  const notice = await screen.waitForEvent<NoticeBody>('notices:new');
  expect(notice).toMatchObject({ kind: 'REJECTED', requestId: id, settingLabel: '最高速度', before: '0.40', after: '0.30', by: 'kanri_b', comment: '現場の確認がまだ' });
  await quiet();
  expect(others.eventsNamed('notices:new')).toEqual([]);
});

test('SETTINGS-092 申請が不承認になったときにログインしていなかった申請者には、次のログインで、不承認になったことを、項目・不承認にした管理者・理由を付けて示す', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING);
  expect((await review(p.kanri_b, id, 'REJECT', '現場の確認がまだ')).status).toBe(200);

  const opeA = await world.api.loginAs('OPERATOR', 'ope_a');
  const notices = await noticesOf(opeA);

  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ kind: 'REJECTED', requestId: id, settingLabel: '最高速度', by: 'kanri_b', comment: '現場の確認がまだ' });
});

test('SETTINGS-097 名前を変えられた管理者にも、自分の申請は、対応を待つ申請として数えない', async () => {
  const p = await background();
  await givenRequest(p.kanri_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expect((await p.kanri_b.patch(`/users/${idOf(p.kanri_a)}`, { username: 'kanri_a2' })).status).toBe(200);

  const renamed = await world.api.loginAs('ADMIN', 'kanri_a2');
  expect(renamed.user!.id).toBe(idOf(p.kanri_a));
  const res = await renamed.get<{ count: number }>('/change-requests/waiting-count');

  expect(res.body).toEqual({ count: 0 });
  // 審査もできない（SETTINGS-013 と同じく、自分の申請は審査できない）
  expectError(await review(renamed, (await testDb().settingChangeRequest.findFirstOrThrow()).id, 'APPROVE'), 403, '自分の申請は承認・不承認できません');
});

test('SETTINGS-115 申請が反映されたら、反映した人を除く全員に、項目・前の値・新しい値・変えた人を付けて知らせ、ログインしていなかった人には次のログインで示す', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  const screens = {
    kanri_a: await world.openScreen(p.kanri_a),
    kanri_c: await world.openScreen(p.kanri_c),
    ope_a: await world.openScreen(p.ope_a),
    ope_b: await world.openScreen(p.ope_b),
  };
  const applier = await world.openScreen(p.kanri_b);

  expect((await apply(p.kanri_b, id)).status).toBe(200);

  const expected = { kind: 'APPLIED', requestId: id, settingLabel: 'ログの保存期間', before: '90', after: '120', by: 'kanri_b', comment: null };
  for (const screen of Object.values(screens)) expect(await screen.waitForEvent<NoticeBody>('notices:new')).toMatchObject(expected);
  await quiet();
  expect(applier.eventsNamed('notices:new')).toEqual([]);
  // あとで閲覧者がログインしたら、同じ知らせが示される
  const etsuran = await world.api.loginAs('VIEWER', 'etsuran');
  expect(await noticesOf(etsuran)).toEqual([expect.objectContaining(expected)]);
});

test('SETTINGS-116 申請のお知らせを読んだら、次からは示さない。ほかの人が読んだ印を付けようとしても、本人には示したままにする', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  expect((await apply(p.kanri_b, id)).status).toBe(200);
  const [notice] = await noticesOf(p.ope_a);

  // オペレーターBが、オペレーターAのお知らせに読んだ印を付けようとする
  expect((await p.ope_b.post('/notices/read', { ids: [notice.id] })).status).toBe(204);
  expect(await noticesOf(p.ope_a)).toEqual([notice]);

  // オペレーターAがそのお知らせを読む
  expect((await p.ope_a.post('/notices/read', { ids: [notice.id] })).status).toBe(204);
  expect(await noticesOf(p.ope_a)).toEqual([]);
});

test('SETTINGS-117 申請のお知らせは、読まなくても、作ってから 30 日たったら示さない', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  expect((await apply(p.kanri_b, id)).status).toBe(200);
  expect(await noticesOf(p.ope_b)).toHaveLength(1);
  await testDb().settingNotice.updateMany({ where: { userId: idOf(p.ope_b) }, data: { createdAt: new Date(Date.now() - 31 * 86_400_000) } });

  const opeB = await world.api.loginAs('OPERATOR', 'ope_b');

  expect(await noticesOf(opeB)).toEqual([]);
});

// =====================================================================
// 一覧と画面の示し方（SETTINGS-074・082・084・090・099・100・102）
// =====================================================================

/** シナリオの 2026-12-03 の時刻 */
const dec3 = (h: number, m: number) => new Date(2026, 11, 3, h, m);

interface Listed {
  settingKey: string;
  status: string;
  direct: boolean;
  requestedByUserId: string;
  requestedByName: string;
  approvals: number;
  approvalsNeeded: number;
}

const listOf = async (as: ApiClient) => {
  const res = await as.get<Listed[]>('/change-requests');
  expect(res.status).toBe(200);
  return res.body;
};

test('SETTINGS-074 管理者が申請の一覧を見たら、ほかの人の終わった申請と直接の変更の記録も、申請した日時の新しい順に示し、直接の変更には印を付ける', async () => {
  const p = await background();
  await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.REJECTED, [], { at: dec3(10, 0) });
  await givenRequest(p.ope_b, 'maxSpeed', '0.30', ChangeRequestStatus.APPLIED, [], { at: dec3(10, 5) });
  await givenRequest(p.kanri_b, 'battWarn', '35', ChangeRequestStatus.APPLIED, [], { at: dec3(10, 10), direct: true });

  const list = await listOf(p.kanri_a);

  expect(list.map((r) => ({ key: r.settingKey, by: r.requestedByName, direct: r.direct }))).toEqual([
    { key: 'battWarn', by: 'kanri_b', direct: true },
    { key: 'maxSpeed', by: 'ope_b', direct: false },
    { key: 'logRetention', by: 'ope_a', direct: false },
  ]);
});

test('SETTINGS-102 申請の一覧では、処理中（承認待ち・変更待ち）の申請を、申請した日時の古い順に、終わった申請と直接の変更の記録より先に示す', async () => {
  const p = await background();
  await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING, [], { at: dec3(10, 0) });
  await givenRequest(p.ope_a, 'battMin', '15', ChangeRequestStatus.APPROVED, [approve(p.kanri_c)], { at: dec3(10, 2) });
  await givenRequest(p.ope_b, 'maxSpeed', '0.30', ChangeRequestStatus.APPLIED, [], { at: dec3(10, 5) });
  await givenRequest(p.kanri_b, 'battWarn', '35', ChangeRequestStatus.APPLIED, [], { at: dec3(10, 10), direct: true });

  const list = await listOf(p.kanri_a);

  expect(list.map((r) => ({ key: r.settingKey, status: r.status }))).toEqual([
    { key: 'logRetention', status: 'PENDING' },
    { key: 'battMin', status: 'APPROVED' },
    { key: 'battWarn', status: 'APPLIED' },
    { key: 'maxSpeed', status: 'APPLIED' },
  ]);
  // オペレーターの一覧も同じ並び（自分の申請だけ。SETTINGS-040）
  expect((await listOf(p.ope_a)).map((r) => r.settingKey)).toEqual(['logRetention', 'battMin']);
});

test('SETTINGS-082 ほかの人の処理中の申請がある項目は、オペレーターにも、処理中の申請があることとその状態・申請者を示し、申請させない', async () => {
  const p = await background();
  await givenRequest(p.ope_a, 'battWarn', '40', ChangeRequestStatus.PENDING);

  const res = await p.ope_b.get<Record<string, unknown>[]>('/change-requests/open');

  expect(res.status).toBe(200);
  expect(res.body.map((r) => ({ key: r.settingKey, status: r.status, by: r.requestedByName }))).toEqual([{ key: 'battWarn', status: 'PENDING', by: 'ope_a' }]);
  // 理由などの中身は、オペレーターBには返さない
  expect(Object.keys(res.body[0]).sort()).toEqual(['createdAt', 'requestedByName', 'settingKey', 'settingLabel', 'status']);
  // オペレーターBの申請の一覧には、オペレーターAの申請は入らないまま（SETTINGS-040）
  expect(await listOf(p.ope_b)).toEqual([]);
  // オペレーターBは「バッテリー警告」を申請できない
  expectError(await submit(p.ope_b, { key: 'battWarn', value: '45', reason: 'r', effect: 'e' }), 409, OPEN_EXISTS);
  expect(await requestCount()).toBe(1);
});

test('SETTINGS-084 閲覧者に、全項目の今の値を示す（申請を始められないことは画面のテスト、申請を断ることは SETTINGS-004）', async () => {
  const p = await background();

  const res = await p.etsuran.get<{ values: Record<string, string> }>('/settings');

  expect(res.status).toBe(200);
  expect(Object.keys(res.body.values).sort()).toEqual(['autoDispatch', 'battMin', 'battWarn', 'hours', 'keepout', 'logRetention', 'loginHours', 'map', 'maxSpeed', 'obstacle']);
});

test('SETTINGS-090 承認待ちの申請を審査できる管理者には、要る承認の数のうち、何人が承認したかを示す', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'maxSpeed', '0.30', ChangeRequestStatus.PENDING);

  expect((await review(p.kanri_a, id, 'APPROVE')).status).toBe(200);

  for (const admin of [p.kanri_b, p.kanri_c]) {
    const r = (await listOf(admin)).find((x) => x.settingKey === 'maxSpeed')!;
    expect({ status: r.status, approvals: r.approvals, approvalsNeeded: r.approvalsNeeded }).toEqual({ status: 'PENDING', approvals: 1, approvalsNeeded: 2 });
  }
});

test('SETTINGS-099 名前を変えられた申請者にも、運行管理システムは利用者で判断して自分の申請を返し、承認待ちなら取り下げられる', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.PENDING);
  expect((await p.kanri_a.patch(`/users/${idOf(p.ope_a)}`, { username: 'ope_a2' })).status).toBe(200);

  const renamed = await world.api.loginAs('OPERATOR', 'ope_a2');
  const list = await listOf(renamed);

  // 申請者の名前は申請したときのまま。自分の申請かどうかは利用者 ID で見る（画面も同じ。frontend のテスト）
  expect(list.map((r) => ({ key: r.settingKey, by: r.requestedByName, mine: r.requestedByUserId === renamed.user!.id }))).toEqual([{ key: 'logRetention', by: 'ope_a', mine: true }]);
  expect((await withdraw(renamed, id)).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.WITHDRAWN);
});

test('SETTINGS-100 今の設定の値には、項目ごとに、最後に変えた人と変えた日時を、閲覧者も含めて全員に示す', async () => {
  const p = await background();
  const id = await givenRequest(p.ope_a, 'logRetention', '120', ChangeRequestStatus.APPROVED, [approve(p.kanri_b)]);
  const before = new Date();
  expect((await apply(p.kanri_b, id)).status).toBe(200);
  const after = new Date();

  const res = await p.etsuran.get<{ values: Record<string, string>; changes: Record<string, { byName: string | null; at: string }> }>('/settings');

  expect(res.body.values.logRetention).toBe('120');
  expect(res.body.changes.logRetention.byName).toBe('kanri_b');
  between(new Date(res.body.changes.logRetention.at), before, after);
  // 一度も変えていない項目には、変えた人も日時も無い
  expect(res.body.changes.battWarn).toBeUndefined();
});

// =====================================================================
// 立入禁止エリア：足すのは L2、消すのは L3（SETTINGS-113・114）。値は地図ごとの四角の一覧（packages/domain の settings/keepout.ts）
// =====================================================================

const KEEPOUT_DB_KEY = 'map.keepout_zones';
type Rect = { x1: number; y1: number; x2: number; y2: number };
const AREA_2_4 = { x1: 2, y1: 0, x2: 4, y2: 1 }; // x 2〜4・y 0〜1
const AREA_5_6 = { x1: 5, y1: 0, x2: 6, y2: 1 }; // x 5〜6・y 0〜1
/** warehouse_a の立入禁止エリアの値（地図・四角の並びは、運行管理システムが保存するときの形） */
const keepoutOf = (...rects: Rect[]) => (rects.length ? JSON.stringify({ warehouse_a: rects }) : '未設定');

/** 使用する地図は warehouse_a で、立入禁止エリア（x 2〜4・y 0〜1）がある */
async function givenKeepoutOnWarehouseA() {
  await givenSetting('map.active', 'warehouse_a');
  await givenSetting(KEEPOUT_DB_KEY, keepoutOf(AREA_2_4));
}

const keepoutNow = async (as: ApiClient) => (await as.get<{ values: Record<string, string> }>('/settings')).body.values.keepout;

test.each([
  {
    label: '地図の上で選んだ範囲（x 5〜6・y 0〜1）を足す',
    value: keepoutOf(AREA_2_4, AREA_5_6),
    left: keepoutOf(AREA_2_4, AREA_5_6),
    refused: null,
  },
  {
    label: '立入禁止エリア（x 2〜4・y 0〜1）を消す',
    value: keepoutOf(),
    left: keepoutOf(AREA_2_4),
    refused: 'L3 の項目は、管理者でも申請と2人の承認が必要です',
  },
  {
    label: '範囲（x 5〜6・y 0〜1）を足し、立入禁止エリア（x 2〜4・y 0〜1）を消す（混ざっていたら消す側）',
    value: keepoutOf(AREA_5_6),
    left: keepoutOf(AREA_2_4),
    refused: 'L3 の項目は、管理者でも申請と2人の承認が必要です',
  },
] as const)('SETTINGS-113 管理者が warehouse_a の立入禁止エリアを直接変える：$label', async ({ value, left, refused }) => {
  const p = await background();
  await givenKeepoutOnWarehouseA();
  const count = await requestCount();

  const res = await p.kanri_a.post('/settings/direct', { key: 'keepout', value, reason: '通路の工事', signature: TEST_PASSWORD });

  if (refused) {
    expectError(res, 403, refused);
    // 申請も記録も増えない
    expect(await requestCount()).toBe(count);
  } else {
    expect(res.status).toBe(201);
    // 変更済みの申請が1つ記録され、直接の変更の印が付く。足すだけなので L2 として残す
    const records = await testDb().settingChangeRequest.findMany();
    expect(records.map((r) => ({ key: r.settingKey, status: r.status, direct: r.direct, rank: r.rank, reason: r.reason, before: r.currentValue, after: r.appliedValue }))).toEqual([
      { key: 'keepout', status: ChangeRequestStatus.APPLIED, direct: true, rank: 2, reason: '通路の工事', before: keepoutOf(AREA_2_4), after: value },
    ]);
  }
  // warehouse_a の立入禁止エリア
  expect(await keepoutNow(p.etsuran)).toBe(left);
});

test.each([
  {
    label: '地図の上で選んだ範囲（x 5〜6・y 0〜1）を足す申請は、理由と効果で申請でき、管理者Aの承認だけで',
    value: keepoutOf(AREA_2_4, AREA_5_6),
    body: { reason: '通路の工事', effect: '工事の場所に車両が入らない' },
    rank: 2,
    approvers: ['kanri_a'],
  },
  {
    label: '立入禁止エリア（x 2〜4・y 0〜1）を消す申請は、理由・効果・安全のルール案と誓約の3項目への同意で申請でき、管理者Aと管理者Bの承認で',
    value: keepoutOf(),
    body: { reason: '工事が終わった', effect: '通路をまた通れる', safetyRule: '消した日は、通路の前で人が見守る', pledges: PLEDGES },
    rank: 3,
    approvers: ['kanri_a', 'kanri_b'],
  },
] as const)('SETTINGS-114 $label変更待ちにする', async ({ value, body, rank, approvers }) => {
  const p = await background();
  await givenKeepoutOnWarehouseA();

  const res = await p.ope_a.post<{ id: string }>('/change-requests', { key: 'keepout', value, ...body });
  expect(res.status).toBe(201);
  const id = res.body.id;
  const created = await loadRequest(id);
  expect({ status: created.status, rank: created.rank, before: created.currentValue, requested: created.requestedValue }).toEqual({
    status: ChangeRequestStatus.PENDING,
    rank,
    before: keepoutOf(AREA_2_4),
    requested: value,
  });

  // 1人目の承認。L3 ならまだ承認待ち
  expect((await review(p[approvers[0]], id, 'APPROVE')).status).toBe(200);
  if (approvers.length === 2) {
    expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
    expect((await review(p[approvers[1]], id, 'APPROVE')).status).toBe(200);
  }

  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.APPROVED);
  // 反映するまでは、立入禁止エリアは変わらない
  expect(await keepoutNow(p.etsuran)).toBe(keepoutOf(AREA_2_4));
});

test.each([
  { label: '消す申請に、安全のルール案が無い', value: keepoutOf(), body: { reason: '工事が終わった', effect: '通路をまた通れる' }, error: '安全に関するルール案を入力してください' },
  { label: '足して消す申請に、誓約が無い', value: keepoutOf(AREA_5_6), body: { reason: '工事の場所が変わった', effect: '新しい工事の場所に入らない', safetyRule: '入れ替える間は手で動かす' }, error: '誓約の3項目すべてに同意してください' },
  { label: '足す申請に、効果が無い', value: keepoutOf(AREA_2_4, AREA_5_6), body: { reason: '通路の工事' }, error: '変更による効果を入力してください' },
] as const)('SETTINGS-114 $label なら、申請を断り、申請は増えない', async ({ value, body, error }) => {
  const p = await background();
  await givenKeepoutOnWarehouseA();

  expectError(await p.ope_a.post('/change-requests', { key: 'keepout', value, ...body }), 400, error);
  expect(await requestCount()).toBe(0);
});

test('立入禁止エリアの値が地図ごとの四角の一覧でなければ（前の作りの自由文など）、直接の変更を断り、値は変わらない', async () => {
  const p = await background();
  await givenKeepoutOnWarehouseA();

  expectError(await p.kanri_a.post('/settings/direct', { key: 'keepout', value: '倉庫の奥', signature: TEST_PASSWORD }), 400, '立入禁止エリアは、地図の上の四角（x・y とも始まりが終わりより小さい範囲）で指定してください');
  expectError(
    await p.kanri_a.post('/settings/direct', { key: 'keepout', value: JSON.stringify({ warehouse_a: [AREA_2_4, { x1: 6, y1: 0, x2: 5, y2: 1 }] }), signature: TEST_PASSWORD }),
    400,
    '立入禁止エリアは、地図の上の四角（x・y とも始まりが終わりより小さい範囲）で指定してください',
  );
  expect(await keepoutNow(p.etsuran)).toBe(keepoutOf(AREA_2_4));
});

test('前の作りで保存した自由文の立入禁止エリアは、そのまま読め、地図の上のエリアに置き換えるのは消す側（L3）として扱う', async () => {
  const p = await background();
  await givenSetting('map.active', 'warehouse_a');
  await givenSetting(KEEPOUT_DB_KEY, '倉庫の奥の通路');

  expect(await keepoutNow(p.etsuran)).toBe('倉庫の奥の通路');
  expectError(await p.kanri_a.post('/settings/direct', { key: 'keepout', value: keepoutOf(AREA_5_6), signature: TEST_PASSWORD }), 403, 'L3 の項目は、管理者でも申請と2人の承認が必要です');
  expect(await keepoutNow(p.etsuran)).toBe('倉庫の奥の通路');
});

test('SETTINGS-114 前の作りの自由文を地図の上のエリアに置き換える申請は、消す側（L3）として、安全のルール案と誓約を求め、管理者2人の承認で変更待ちにする', async () => {
  const p = await background();
  await givenSetting('map.active', 'warehouse_a');
  await givenSetting(KEEPOUT_DB_KEY, '倉庫の奥の通路');
  const value = keepoutOf(AREA_5_6);

  // 効果だけでは断る（L3 なので安全のルール案が要る）
  expectError(await p.ope_a.post('/change-requests', { key: 'keepout', value, reason: '地図の上で決め直す', effect: '範囲がはっきりする' }), 400, '安全に関するルール案を入力してください');

  const res = await p.ope_a.post<{ id: string }>('/change-requests', { key: 'keepout', value, reason: '地図の上で決め直す', effect: '範囲がはっきりする', safetyRule: '置き換えた日は通路の前で人が見守る', pledges: PLEDGES });
  expect(res.status).toBe(201);
  const id = res.body.id;
  expect((await loadRequest(id)).rank).toBe(3);

  expect((await review(p.kanri_a, id, 'APPROVE')).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.PENDING);
  expect((await review(p.kanri_b, id, 'APPROVE')).status).toBe(200);
  expect((await loadRequest(id)).status).toBe(ChangeRequestStatus.APPROVED);
  expect(await keepoutNow(p.etsuran)).toBe('倉庫の奥の通路');
});
