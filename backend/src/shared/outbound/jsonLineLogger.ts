// shared/outbound/jsonLineLogger.ts
// 開発者向けの記録のポート（shared/application/logger.ts）の本物（docs/architecture.md の 11.5）。
//   - 標準出力：人が読める1行（開発中にターミナルで読むため）
//   - ファイル：1件を1行の JSON。日ごとに分ける（backend-2026-12-08.jsonl）。startFiles を呼んだあとだけ書く
//     （本番は main/app.ts が backend/logs に、シナリオのテストは test/support/devLog.ts が使い捨てのフォルダに書かせる）
//   - 1件ずつ書き終えてから次へ進む（落ちる直前の行まで残すため）。ファイルに書けないときは、標準出力にだけ出して続ける
//   - 日付が替わって、その日の最初の記録をファイルに書いたら onNewDay で知らせる（main がここで保存期間を過ぎたファイルを消す。SETTINGS-116）。
//     消すためのタイマーは持たない（ずっと動かし続けても、日付が替わった直後に1日1回だけ走る）
import fs from 'node:fs';
import path from 'node:path';
import type { LogContext, LogEntry, Logger } from '../application/logger';

export type LogLevel = 'info' | 'warn' | 'error';

/** ファイルに書く1件の形（11.5 の表） */
export interface LogRecord {
  time: string;
  level: LogLevel;
  event: string;
  context: LogContext;
  vehicleId?: string;
  taskId?: string;
  userId?: string;
  msg: string;
  err?: { name?: string; message: string; code?: string; stack?: string };
  detail?: Record<string, unknown>;
}

const FILE_PREFIX = 'backend-';
const FILE_SUFFIX = '.jsonl';
const FILE_PATTERN = /^backend-(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** その場所の日付（YYYY-MM-DD） */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** ISO 8601。ミリ秒と時差付き（2026-12-08T10:00:00.123+09:00） */
export function localIso(d: Date): string {
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return `${localDate(d)}T${time}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** 例外を、名前・文・コード・スタックにする */
export function errorToJson(e: unknown): NonNullable<LogRecord['err']> {
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    return { name: e.name, message: e.message, ...(typeof code === 'string' ? { code } : {}), stack: e.stack };
  }
  return { message: String(e) };
}

export function toRecord(now: Date, level: LogLevel, context: LogContext, entry: LogEntry): LogRecord {
  const { event, msg, vehicleId, taskId, userId, err, detail } = entry;
  return {
    time: localIso(now),
    level,
    event,
    context,
    ...(vehicleId !== undefined ? { vehicleId } : {}),
    ...(taskId !== undefined ? { taskId } : {}),
    ...(userId !== undefined ? { userId } : {}),
    msg,
    ...(err !== undefined ? { err: errorToJson(err) } : {}),
    ...(detail !== undefined ? { detail } : {}),
  };
}

/** JSON にする。detail に JSON にできない値（循環など）があっても、記録は捨てない */
export function toJsonLine(record: LogRecord): string {
  try {
    return JSON.stringify(record);
  } catch {
    return JSON.stringify({ ...record, detail: { unserializable: String(record.detail) } });
  }
}

/** 標準出力の1行（10:00:00.123 WARN fleet-monitoring HEARTBEAT_LOST AGV-01 …）。スタックは次の行から */
export function toReadableLine(record: LogRecord): string {
  const ids = [record.vehicleId, record.taskId && `task:${record.taskId}`, record.userId && `user:${record.userId}`].filter(Boolean).join(' ');
  let detail = '';
  if (record.detail !== undefined) {
    try {
      detail = ` ${JSON.stringify(record.detail)}`;
    } catch {
      detail = ` ${String(record.detail)}`;
    }
  }
  const head = [record.time.slice(11, 23), record.level.toUpperCase(), record.context, record.event, ids].filter(Boolean).join(' ');
  const err = record.err ? `\n${record.err.stack ?? `${record.err.name ?? 'Error'}: ${record.err.message}`}` : '';
  return `${head} ${record.msg}${detail}${err}`;
}

export interface LogSinkOptions {
  now?: () => Date;
  /** 標準出力（info）へ書く */
  out?: (line: string) => void;
  /** 標準エラー（warn・error と、ファイルに書けなかった知らせ）へ書く */
  errOut?: (line: string) => void;
}

export class LogSink {
  private dir: string | null = null;
  private failing = false;
  /** 最後にファイルへ書いた日付（YYYY-MM-DD） */
  private lastDate: string | null = null;
  private newDayListener: (() => void) | null = null;
  private readonly now: () => Date;
  private readonly out: (line: string) => void;
  private readonly errOut: (line: string) => void;

  constructor(options: LogSinkOptions = {}) {
    this.now = options.now ?? (() => new Date());
    // 記録の書き先なので、ここだけは console に書く（ほかは記録の口を通す。eslint.config.mjs の no-console）。
    // console を通すと、シナリオのテストの道具が、通ったテストの分を隠せる（vitest.scenarios.config.mts の silent）
    // eslint-disable-next-line no-console
    this.out = options.out ?? ((line) => console.log(line));
    // eslint-disable-next-line no-console
    this.errOut = options.errOut ?? ((line) => console.error(line));
  }

  /** ファイルにも書き始める（フォルダが無ければ作る） */
  startFiles(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.dir = dir;
  }

  /** ファイルに書くのをやめる（シナリオのテストで、使い捨てのフォルダを消す前に） */
  stopFiles() {
    this.dir = null;
    this.lastDate = null;
  }

  /** 日付が替わって、その日の最初の記録をファイルに書いたら呼ぶ（起動した日も、最初の記録で呼ぶ）。記録を書く処理は待たない */
  onNewDay(listener: () => void) {
    this.newDayListener = listener;
  }

  /** コンテキストを付けた口を作る */
  logger(context: LogContext): Logger {
    return {
      info: (entry) => this.write('info', context, entry),
      warn: (entry) => this.write('warn', context, entry),
      error: (entry) => this.write('error', context, entry),
    };
  }

  write(level: LogLevel, context: LogContext, entry: LogEntry) {
    const now = this.now();
    const record = toRecord(now, level, context, entry);
    (level === 'info' ? this.out : this.errOut)(toReadableLine(record));
    if (!this.dir) return;
    const date = localDate(now);
    this.append(path.join(this.dir, `${FILE_PREFIX}${date}${FILE_SUFFIX}`), toJsonLine(record));
    if (date !== this.lastDate) {
      this.lastDate = date;
      this.newDayListener?.();
    }
  }

  /** days 日より前の日付のファイルを消し、消したファイルの名前を返す（今日を含めて days 日分を残す） */
  deleteOlderThan(days: number): string[] {
    if (!this.dir) return [];
    const today = this.now();
    const keepFrom = localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1)));
    const deleted: string[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      const m = FILE_PATTERN.exec(name);
      if (!m || `${m[1]}-${m[2]}-${m[3]}` >= keepFrom) continue;
      fs.rmSync(path.join(this.dir, name), { force: true });
      deleted.push(name);
    }
    return deleted;
  }

  private append(file: string, line: string) {
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf-8');
      this.failing = false;
    } catch (e) {
      // 続けて失敗しているあいだは、知らせを1回だけにする（標準エラーが埋まらないように）
      if (!this.failing) this.errOut(`記録のファイルに書けません（標準出力にだけ出して続けます）: ${file}: ${errorToJson(e).message}`);
      this.failing = true;
    }
  }
}
