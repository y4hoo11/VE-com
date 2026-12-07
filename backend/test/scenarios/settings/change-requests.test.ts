// spec/settings/change-requests.feature のシナリオのテスト。外の窓口（HTTP の API・画面の Socket.IO・DB）だけを通す（docs/architecture.md の 16.1）
//
// Background の利用者（管理者 kanri_a・kanri_b・kanri_c、オペレーター ope_a・ope_b、閲覧者 etsuran）は、テストごとに作ってログインする。
// 設定の値（ログの保存期間 90・バッテリー警告 30・割り当てない電池残量 20・最高速度 0.40 m/s）は、どれも既定値なので入れない。
// シナリオの日時（2026-12-03 11:00 など）は、テストでは今の時刻を使い、操作の前後に挟まれていることと、回答の順を確かめる。
//
// 書いていないもの（@ready のまま。まだ作っていない）：
//   - SETTINGS-076・077・086・090・091・092・097・099・100（知らせる相手と中身、ログインしたときの件数、画面の示し方）
//   - SETTINGS-080・081・087・088・089・101・112（ほぼ同時の操作）
//   - SETTINGS-020〜022・030〜032・070・073・075・098・110・111（取り下げた日時、サインのパスワード、変更待ちの取り下げ・不承認）
//   - SETTINGS-074・082・084・102（一覧と画面）、SETTINGS-113・114（立入禁止エリア。仕様を組み直してから）
import { expect, test } from 'vitest';
import { ChangeRequestStatus, ReviewDecision, type Prisma } from '@prisma/client';
import { setupScenario, testDb, type ApiClient, type ApiResponse, type RoleName } from '../../support';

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
  maxSpeed: { label: '最高速度', rank: 3, current: '0.40' },
} as const;
type ItemKey = keyof typeof ITEMS;

interface GivenReview {
  by: ApiClient;
  decision: ReviewDecision;
  comment?: string;
  at?: Date;
}

/** 申請者 by が key を value にする申請を、その状態で作る（回答も付ける） */
async function givenRequest(by: ApiClient, key: ItemKey, value: string, status: ChangeRequestStatus, reviews: GivenReview[] = []) {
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
              ? await as.post(`/change-requests/${id}/apply`, { signature: as.user!.username })
              : await as.post('/settings/direct', { key: 'logRetention', value: '120', reason: '監査のため', signature: as.user!.username });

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
