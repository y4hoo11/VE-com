// 開発者向けの記録の書き先（docs/architecture.md の 11.5）：標準出力は読める1行、ファイルは日ごとの1行 JSON、保存期間を過ぎたファイルを消す
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { LogEntry } from '../application/logger';
import { LogSink, localIso, toReadableLine, toRecord } from './jsonLineLogger';
import { makeLogFileCleanup } from './logging';

let dir: string;
let now: Date;
let out: string[];
let errOut: string[];
const makeSink = () => new LogSink({ now: () => now, out: (l) => out.push(l), errOut: (l) => errOut.push(l), repeatTimer: false });
/** 今の時刻を ms だけ進める */
const advance = (ms: number) => (now = new Date(now.getTime() + ms));
const readLines = (name: string) =>
  fs
    .readFileSync(path.join(dir, name), 'utf-8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vecon-log-'));
  now = new Date(2026, 11, 8, 10, 0, 0, 123);
  out = [];
  errOut = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('時刻は、ミリ秒と時差付きの ISO 8601 で書く', () => {
  expect(localIso(now)).toMatch(/^2026-12-08T10:00:00\.123[+-]\d{2}:\d{2}$/);
});

test('ファイルには、11.5 の項目を1行の JSON で書く。コンテキストは口を作るときに付く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('fleet-monitoring').warn({ event: 'MQTT_MESSAGE_TIMEOUT', msg: '時間切れ', vehicleId: 'AGV-01', detail: { kind: 'task' } });

  const [line] = readLines('backend-2026-12-08.jsonl');
  expect(line).toEqual({ time: localIso(now), level: 'warn', event: 'MQTT_MESSAGE_TIMEOUT', context: 'fleet-monitoring', vehicleId: 'AGV-01', msg: '時間切れ', detail: { kind: 'task' } });
});

test('例外は、名前・文・コード・スタックにして書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const err = Object.assign(new Error('つながらない'), { code: 'ECONNREFUSED' });
  sink.logger('shared').error({ event: 'DB_UNREACHABLE', msg: 'DB につながらなかった', err });

  const [line] = readLines('backend-2026-12-08.jsonl');
  expect(line.err).toMatchObject({ name: 'Error', message: 'つながらない', code: 'ECONNREFUSED' });
  expect(line.err.stack).toContain('つながらない');
});

test('標準出力には、人が読める1行を出す。warn・error は標準エラーへ', () => {
  const sink = makeSink();
  sink.logger('dispatch').info({ event: 'TASK_ASSIGNED', msg: '割り当てた', taskId: 'T1', vehicleId: 'AGV-01' });
  sink.logger('safety').error({ event: 'WEB_ESTOP', msg: '止めた', vehicleId: 'AGV-02', userId: 'u1' });

  expect(out).toEqual(['10:00:00.123 INFO dispatch TASK_ASSIGNED AGV-01 task:T1 割り当てた']);
  expect(errOut).toEqual(['10:00:00.123 ERROR safety WEB_ESTOP AGV-02 user:u1 止めた']);
});

test('startFiles を呼ぶまでは、ファイルを作らない（テストで記録のファイルを残さないため）', () => {
  makeSink().logger('shared').info({ event: 'SERVER_STARTED', msg: '起動した' });
  expect(fs.readdirSync(dir)).toEqual([]);
});

test('日が替わったら、新しいファイルに書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '1日目' });
  now = new Date(2026, 11, 9, 0, 0, 0, 1);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '2日目' });

  expect(fs.readdirSync(dir).sort()).toEqual(['backend-2026-12-08.jsonl', 'backend-2026-12-09.jsonl']);
  expect(readLines('backend-2026-12-09.jsonl').map((l) => l.msg)).toEqual(['2日目']);
});

test('SETTINGS-118 日付が替わって、その日の最初の開発者向けの記録を残すとき、「ログの保存期間」を過ぎた日の記録を消す（今日を含めて保存期間の日数分を残す）', async () => {
  // 「ログの保存期間」が 90 日で、今は 2026-12-08。記録の名前でないファイルは触らない
  const sink = makeSink();
  sink.startFiles(dir);
  for (const name of ['backend-2026-09-09.jsonl', 'backend-2026-09-10.jsonl', 'memo.txt']) fs.writeFileSync(path.join(dir, name), '');
  const written: LogEntry[] = [];
  const log = { info: (e: LogEntry) => void written.push(e), warn: () => {}, error: (e: LogEntry) => void written.push(e) };
  const cleanup = makeLogFileCleanup({ sink, retentionDays: async () => 90, log });
  const runs: Promise<void>[] = [];
  sink.onNewDay(() => void runs.push(cleanup()));

  // 2026-12-08 の最初の記録
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '起動した' });
  await Promise.all(runs);

  expect(fs.readdirSync(dir).sort()).toEqual(['backend-2026-09-10.jsonl', 'backend-2026-12-08.jsonl', 'memo.txt']);
  expect(written).toEqual([expect.objectContaining({ event: 'LOG_FILES_DELETED', detail: { days: 90, files: ['backend-2026-09-09.jsonl'] } })]);

  // 同じ日の2件目からの記録では、消す処理は走らない
  sink.logger('shared').info({ event: 'SOCKET_CONNECTED', msg: '2件目' });
  expect(runs).toHaveLength(1);

  // 日付が替わったら、その日の最初の記録で、もう一度走る
  now = new Date(2026, 11, 9, 0, 0, 0, 1);
  sink.logger('shared').info({ event: 'SOCKET_CONNECTED', msg: '次の日' });
  await Promise.all(runs);
  expect(runs).toHaveLength(2);
  expect(fs.readdirSync(dir).sort()).toEqual(['backend-2026-12-08.jsonl', 'backend-2026-12-09.jsonl', 'memo.txt']);
});

test('ファイルに書き始めるまでは、日付が替わった知らせを出さない', () => {
  const sink = makeSink();
  let called = 0;
  sink.onNewDay(() => void called++);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '起動した' });
  expect(called).toBe(0);
});

test('保存期間を読めなくても、止まらずに記録に残す', async () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const written: LogEntry[] = [];
  const log = { info: () => {}, warn: () => {}, error: (e: LogEntry) => void written.push(e) };

  await makeLogFileCleanup({ sink, retentionDays: async () => Promise.reject(new Error('DB につながらない')), log })();

  expect(written.map((e) => e.event)).toEqual(['LOG_FILES_DELETE_FAILED']);
});

test('ファイルに書けないときは、標準出力にだけ出して続ける。続けて失敗しているあいだの知らせは1回だけ', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  fs.mkdirSync(path.join(dir, 'backend-2026-12-08.jsonl')); // 同じ名前のフォルダがあると書けない
  const log = sink.logger('shared');
  log.info({ event: 'SERVER_STARTED', msg: '1' });
  log.info({ event: 'SERVER_STARTED', msg: '2' });

  expect(out).toHaveLength(2);
  expect(errOut.filter((l) => l.startsWith('記録のファイルに書けません'))).toHaveLength(1);
});

test('detail が JSON にできなくても、記録は捨てない', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const record = toRecord(now, 'info', 'shared', { event: 'SERVER_STARTED', msg: '起動した', detail: cyclic });
  expect(() => toReadableLine(record)).not.toThrow();

  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '起動した', detail: cyclic });
  expect(readLines('backend-2026-12-08.jsonl')[0].detail).toEqual({ unserializable: '[object Object]' });
});

// ---- 同じ警告・異常の繰り返しをまとめる ----

const dbDown = () => Object.assign(new Error('DB につながらない'), { code: 'P1001' });

test('同じ異常の2件目からは書かずに数え、1分ごとに「何回・いつからいつまで」の1行だけ書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('fleet-monitoring');
  log.error({ event: 'MQTT_MESSAGE_FAILED', msg: '定期報告の処理が失敗した', vehicleId: 'AGV-01', err: dbDown() });
  for (let i = 0; i < 59; i++) {
    advance(1000);
    log.error({ event: 'MQTT_MESSAGE_FAILED', msg: '定期報告の処理が失敗した', vehicleId: 'AGV-01', err: dbDown() });
  }
  advance(1000);
  sink.flushRepeats();

  const lines = readLines('backend-2026-12-08.jsonl');
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({ event: 'MQTT_MESSAGE_FAILED', vehicleId: 'AGV-01', err: { message: 'DB につながらない' } });
  expect(lines[1]).toMatchObject({
    level: 'error',
    event: 'MQTT_MESSAGE_FAILED',
    context: 'fleet-monitoring',
    vehicleId: 'AGV-01',
    detail: { repeated: 59, from: localIso(new Date(2026, 11, 8, 10, 0, 1, 123)), to: localIso(new Date(2026, 11, 8, 10, 0, 59, 123)) },
  });
  expect(lines[1].err).toEqual({ name: 'Error', message: 'DB につながらない', code: 'P1001' }); // まとめた行には、スタックを繰り返さない
});

test('続いているあいだは、1分ごとにまとめた行を書く（途中で止まっても、最後の行から1分以内の幅で、いつまで続いたかが分かる）', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('shared');
  log.error({ event: 'DB_UNREACHABLE', msg: 'DB につながらなかった', err: dbDown() });
  for (let minute = 0; minute < 3; minute++) {
    advance(30_000);
    log.error({ event: 'DB_UNREACHABLE', msg: 'DB につながらなかった', err: dbDown() });
    advance(30_000);
    sink.flushRepeats();
  }

  expect(readLines('backend-2026-12-08.jsonl').map((l) => l.detail?.repeated)).toEqual([undefined, 1, 1, 1]);
});

test('1分間1回も起きなければまとめるのをやめ、次はまた最初の1件として全部書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('fleet-monitoring');
  log.error({ event: 'OFFLINE_CHECK_FAILED', msg: '通信断の見回りが失敗した', err: dbDown() });
  advance(60_000);
  sink.flushRepeats(); // 1分間、2件目が無い
  advance(1000);
  log.error({ event: 'OFFLINE_CHECK_FAILED', msg: '通信断の見回りが失敗した', err: dbDown() });

  const lines = readLines('backend-2026-12-08.jsonl');
  expect(lines).toHaveLength(2);
  expect(lines.every((l) => l.err?.message === 'DB につながらない' && l.detail === undefined)).toBe(true);
});

test('例外の文・車両・出来事の種類が違えば、別の記録として書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('fleet-monitoring');
  log.error({ event: 'MQTT_MESSAGE_FAILED', msg: '失敗', vehicleId: 'AGV-01', err: dbDown() });
  log.error({ event: 'MQTT_MESSAGE_FAILED', msg: '失敗', vehicleId: 'AGV-01', err: new Error('時間切れ') });
  log.error({ event: 'MQTT_MESSAGE_FAILED', msg: '失敗', vehicleId: 'AGV-02', err: dbDown() });
  log.error({ event: 'OFFLINE_CHECK_FAILED', msg: '失敗', err: dbDown() });

  expect(readLines('backend-2026-12-08.jsonl')).toHaveLength(4);
});

test('例外の付いていない記録（状態の変化・緊急停止・命令を送ったことなど）は、同じものが続いてもまとめない', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('shared');
  log.info({ event: 'SOCKET_CONNECTED', msg: '画面がつながった' });
  log.info({ event: 'SOCKET_CONNECTED', msg: '画面がつながった' });
  const safety = sink.logger('safety');
  safety.error({ event: 'EMERGENCY_REPORTED', msg: 'AGV-01 が緊急停止を知らせてきた: 非常停止ボタン', vehicleId: 'AGV-01' });
  safety.error({ event: 'EMERGENCY_REPORTED', msg: 'AGV-01 が緊急停止を知らせてきた: 非常停止ボタン', vehicleId: 'AGV-01' });
  safety.error({ event: 'WEB_ESTOP', msg: '画面から AGV-01 の緊急停止を受けた', vehicleId: 'AGV-01', userId: 'u1' });
  safety.error({ event: 'WEB_ESTOP', msg: '画面から AGV-01 の緊急停止を受けた', vehicleId: 'AGV-01', userId: 'u1' });

  expect(readLines('backend-2026-12-08.jsonl')).toHaveLength(6);
});

test('同じ例外でも、利用者・msg・detail（どの API か）が違えば、別の記録として書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('dispatch');
  const fail = (msg: string, userId: string, path: string) => log.error({ event: 'HTTP_REQUEST_FAILED', msg, err: dbDown(), userId, detail: { method: 'GET', path } });
  fail('タスクの一覧の取得が失敗した', 'u1', '/api/tasks');
  fail('タスクの一覧の取得が失敗した', 'u2', '/api/tasks');
  fail('タスクの作成が失敗した', 'u1', '/api/tasks/new');
  fail('タスクの一覧の取得が失敗した', 'u1', '/api/tasks'); // 1件目と同じなので数えるだけ

  expect(readLines('backend-2026-12-08.jsonl').map((l) => [l.msg, l.userId])).toEqual([
    ['タスクの一覧の取得が失敗した', 'u1'],
    ['タスクの一覧の取得が失敗した', 'u2'],
    ['タスクの作成が失敗した', 'u1'],
  ]);
  advance(60_000);
  sink.flushRepeats();
  expect(readLines('backend-2026-12-08.jsonl')[3]).toMatchObject({ userId: 'u1', detail: { method: 'GET', path: '/api/tasks', repeated: 1 } });
});

test('止まるときに書けるよう、まとめた分は flushRepeats を呼べば数えた分だけ書く（数えた分が無ければ書かない）', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('shared');
  log.error({ event: 'DB_UNREACHABLE', msg: 'DB につながらなかった', err: dbDown() });
  sink.flushRepeats();
  expect(readLines('backend-2026-12-08.jsonl')).toHaveLength(1);
  log.error({ event: 'DB_UNREACHABLE', msg: 'DB につながらなかった', err: dbDown() });
  sink.flushRepeats();
  expect(readLines('backend-2026-12-08.jsonl')).toHaveLength(2);
});

test('起動の途中で今日の記録をもう書いていたら、日付が替わった知らせを登録したときに、すぐ1回呼ぶ', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('auth').error({ event: 'CONFIG_MISSING', msg: '環境変数 JWT_SECRET が設定されていません' });
  let called = 0;
  sink.onNewDay(() => void called++);
  expect(called).toBe(1);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '起動した' });
  expect(called).toBe(1);
});

test('その日の最初の記録をファイルに書けなかったら、次の記録で、もう一度その日の最初の記録として扱う', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  let called = 0;
  sink.onNewDay(() => void called++);
  const blocker = path.join(dir, 'backend-2026-12-08.jsonl');
  fs.mkdirSync(blocker); // 同じ名前のフォルダがあると書けない
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '1' });
  expect(called).toBe(0);
  fs.rmdirSync(blocker);
  sink.logger('shared').info({ event: 'SERVER_STARTED', msg: '2' });
  expect(called).toBe(1);
});

// ---- DB につながらないあいだの標準出力 ----

const unreachable = () => new Error("Invalid `prisma.task.findMany()` invocation:\n\nCan't reach database server at `localhost:5432`");
const startingUp = () => new Error('Error querying the database: FATAL: the database system is starting up');
const notices = () => errOut.filter((l) => l.includes('ERROR DB につながらない'));

test('DB につながらないあいだの失敗は、標準出力には1件ずつ出さず、「DB につながらない」を1行出す。ファイルには全部書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('dispatch').error({ event: 'AUTO_ASSIGN_FAILED', msg: '自動割り当ての見回りが失敗した', err: unreachable() });
  sink.logger('fleet-monitoring').error({ event: 'OFFLINE_CHECK_FAILED', msg: '通信断の見回りが失敗した', err: startingUp() });

  expect(errOut).toHaveLength(1);
  expect(notices()[0]).toContain(path.join(dir, 'backend-2026-12-08.jsonl'));
  const lines = readLines('backend-2026-12-08.jsonl');
  expect(lines.map((l) => l.event)).toEqual(['AUTO_ASSIGN_FAILED', 'OFFLINE_CHECK_FAILED']);
  expect(lines[0].err.stack).toBeDefined();
});

test('DB につながらないことが続くあいだは、多くても1分に1行だけ知らせる（同じ記録をまとめて数えているあいだも）', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('dispatch');
  for (let i = 0; i < 120; i++) {
    log.error({ event: 'TASK_ACK_CHECK_FAILED', msg: '命令の受け取りの見回りに失敗した', err: unreachable() });
    advance(1000);
  }
  expect(notices()).toHaveLength(2);
});

test('起動のときに地点を読めなかったこと（DB_UNREACHABLE）と、安全の失敗は、スタックを省いた1行で出す', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('shared').error({ event: 'DB_UNREACHABLE', msg: '起動のとき、DB の地点を読めなかった', err: unreachable() });
  sink.logger('safety').error({ event: 'SOCKET_REQUEST_FAILED', msg: '緊急停止の処理が失敗した', userId: 'u1', vehicleId: 'AGV-01', err: unreachable() });

  const lines = errOut.filter((l) => !l.includes('ERROR DB につながらない'));
  expect(lines).toEqual([expect.stringMatching(/ERROR shared DB_UNREACHABLE 起動のとき、DB の地点を読めなかった$/), expect.stringMatching(/ERROR safety SOCKET_REQUEST_FAILED AGV-01 user:u1 緊急停止の処理が失敗した$/)]);
  expect(notices()).toHaveLength(1);
});

test('DB につながらないことによる失敗をまとめた行は、ファイルにだけ書く', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  const log = sink.logger('dispatch');
  log.error({ event: 'AUTO_ASSIGN_FAILED', msg: '自動割り当ての見回りが失敗した', err: unreachable() });
  log.error({ event: 'AUTO_ASSIGN_FAILED', msg: '自動割り当ての見回りが失敗した', err: unreachable() });
  advance(60_000);
  sink.flushRepeats();

  expect(errOut).toHaveLength(1);
  expect(readLines('backend-2026-12-08.jsonl')[1].detail).toMatchObject({ repeated: 1 });
});

test('待っても直らない DB の失敗（パスワードの間違いなど）は、今までどおり全部を標準出力に出す', () => {
  const sink = makeSink();
  sink.startFiles(dir);
  sink.logger('dispatch').error({ event: 'AUTO_ASSIGN_FAILED', msg: '自動割り当ての見回りが失敗した', err: new Error('Authentication failed against database server at `localhost`') });

  expect(errOut).toHaveLength(1);
  expect(errOut[0]).toContain('Authentication failed');
  expect(notices()).toHaveLength(0);
});

test('ファイルに書き始める前や、ファイルに書けないときは、DB につながらない失敗も短くせずに標準出力へ出す', () => {
  const sink = makeSink();
  sink.logger('dispatch').error({ event: 'AUTO_ASSIGN_FAILED', msg: '書き始める前', err: unreachable() });
  sink.startFiles(dir);
  fs.mkdirSync(path.join(dir, 'backend-2026-12-08.jsonl')); // 同じ名前のフォルダがあると書けない
  sink.logger('dispatch').error({ event: 'AUTO_ASSIGN_FAILED', msg: '書けないとき', err: unreachable() });

  expect(errOut.filter((l) => l.includes("Can't reach database server"))).toHaveLength(2);
  expect(notices()).toHaveLength(0);
});
