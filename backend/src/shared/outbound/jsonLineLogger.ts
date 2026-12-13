// shared/outbound/jsonLineLogger.ts
// 開発者向けの記録のポート（shared/application/logger.ts）の本物（docs/architecture.md の 11.5）。
//   - 標準出力：人が読める1行（開発中にターミナルで読むため）
//   - ファイル：1件を1行の JSON。日ごとに分ける（backend-2026-12-08.jsonl）。startFiles を呼んだあとだけ書く
//     （本番は main/app.ts が backend/logs に、シナリオのテストは test/support/devLog.ts が使い捨てのフォルダに書かせる）
//   - 1件ずつ書き終えてから次へ進む（落ちる直前の行まで残すため）。ファイルに書けないときは、標準出力にだけ出して続ける
//   - 同じ失敗（例外の付いた記録）の繰り返しはまとめる：最初の1件は全部書き、続くあいだは1分ごとに「何回・いつからいつまで」の1行だけ書く。
//     1分間1回も起きなければまとめるのをやめ、次はまた最初の1件として書く（DB が止まったときに、定期報告の失敗などでファイルが埋まらないように）。
//     例外の付いていない記録（緊急停止・命令を送ったこと・状態の変化など）は、まとめずに毎回書く。止まるときは、まとめた分を書いてから止まる
//   - DB につながらないあいだの失敗は、標準出力でだけ短くする（ファイルには全部書く）。1件ずつは出さず「DB につながらない」の知らせを
//     多くても1分に1行出す。DB_UNREACHABLE と safety の記録は、スタックを省いた1行で出す。まとめた行は、ファイルにだけ書く。
//     ファイルに書けないとき・書き始める前は、短くしない（DB が起動する前に起動すると、ターミナルが埋まるため）
//   - 日付が替わって、その日の最初の記録をファイルに書いたら onNewDay で知らせる（main がここで保存期間を過ぎたファイルを消す。SETTINGS-118）。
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

/** 同じ記録の繰り返しをまとめる幅 [ms] */
export const REPEAT_WINDOW_MS = 60_000;

/** DB につながらないあいだの知らせを、続くあいだに出す間 [ms] */
export const DB_DOWN_NOTICE_MS = 60_000;

/** 待てば直る DB の失敗（DB のサーバーに届かない・起動や停止の途中）。パスワードの間違いなどは入れない */
const DB_DOWN = /Can't reach database server|the database system is (starting up|shutting down|not yet accepting connections)/;

/** DB につながらないことによる失敗か */
export function isDbDown(record: LogRecord): boolean {
  return record.err !== undefined && DB_DOWN.test(record.err.message);
}

/** 同じ失敗か：重さ・コンテキスト・出来事の種類・車両・タスク・利用者・msg・例外の文・detail が全部同じもの */
function repeatKey(record: LogRecord): string {
  let detail: string;
  try {
    detail = JSON.stringify(record.detail ?? null);
  } catch {
    detail = String(record.detail);
  }
  return [record.level, record.context, record.event, record.vehicleId ?? '', record.taskId ?? '', record.userId ?? '', record.msg, record.err?.message ?? '', detail].join('\u0000');
}

interface Repeat {
  /** 最初の1件（まとめた行の形の元） */
  first: LogRecord;
  /** 最後に起きた時刻 */
  lastAt: Date;
  /** まだ書いていない、まとめた分の数と、その最初の時刻 */
  pending: number;
  pendingFrom: Date | null;
}

export interface LogSinkOptions {
  now?: () => Date;
  /** 1分ごとにまとめた行を書く見回りを自分で動かすか（既定は動かす。単体テストでは止めて flushRepeats を呼ぶ） */
  repeatTimer?: boolean;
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
  private readonly repeats = new Map<string, Repeat>();
  /** DB につながらないことを最後に標準出力へ知らせた時刻 */
  private dbDownNoticeAt: Date | null = null;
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
    // 止まっていても、運行管理システムの終了を妨げない（unref）
    if (options.repeatTimer !== false) {
      setInterval(() => this.flushRepeats(), REPEAT_WINDOW_MS).unref();
      // 止まるとき（終わった・落ちた）は、まだ書いていない、まとめた分を書く（書き込みは同期なので、ここで書き終わる）
      process.on('exit', () => this.flushRepeats());
    }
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

  /**
   * 日付が替わって、その日の最初の記録をファイルに書いたら呼ぶ（起動した日も、最初の記録で呼ぶ）。記録を書く処理は待たない。
   * 登録する前に、今日の記録をもう書いていたら（起動の途中の記録など）、すぐに1回呼ぶ
   */
  onNewDay(listener: () => void) {
    this.newDayListener = listener;
    if (this.lastDate !== null) listener();
  }

  /** まとめている途中の失敗を忘れる（シナリオのテストで、テストごとに呼ぶ） */
  resetRepeats() {
    this.repeats.clear();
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
    if (record.err) {
      const key = repeatKey(record);
      const repeat = this.repeats.get(key);
      if (repeat) {
        // 2件目からは数えるだけ（1分ごとに flushRepeats がまとめて書く）
        repeat.lastAt = now;
        repeat.pending++;
        repeat.pendingFrom ??= now;
        // 続くあいだも、DB につながらないことは1分に1行知らせる
        if (this.dir && !this.failing && isDbDown(record)) this.noticeDbDown(now);
        return;
      }
      this.repeats.set(key, { first: record, lastAt: now, pending: 0, pendingFrom: null });
    }
    this.emit(record);
  }

  /**
   * まとめた分を書く（1分ごとに呼ぶ）。数えた分があれば、「何回・いつからいつまで」の1行を書く。
   * 1分間1回も起きていなければ、まとめるのをやめる（次はまた最初の1件として全部書く）
   */
  flushRepeats() {
    const now = this.now();
    for (const [key, r] of this.repeats) {
      if (r.pending > 0 && r.pendingFrom) {
        const { level, context, event, vehicleId, taskId, userId, err, detail } = r.first;
        const from = localIso(r.pendingFrom);
        const to = localIso(r.lastAt);
        this.emit({
          time: localIso(now),
          level,
          event,
          context,
          ...(vehicleId !== undefined ? { vehicleId } : {}),
          ...(taskId !== undefined ? { taskId } : {}),
          ...(userId !== undefined ? { userId } : {}),
          msg: `同じ記録が ${r.pending} 回続いた（${from.slice(11, 19)}〜${to.slice(11, 19)}。1分ごとにまとめて書く）: ${r.first.msg}`,
          // 例外は、名前と文とコードだけ（スタックは最初の1件にある）
          ...(err ? { err: { ...(err.name !== undefined ? { name: err.name } : {}), message: err.message, ...(err.code !== undefined ? { code: err.code } : {}) } } : {}),
          detail: { ...detail, repeated: r.pending, from, to },
        }, true);
        r.pending = 0;
        r.pendingFrom = null;
      } else if (now.getTime() - r.lastAt.getTime() >= REPEAT_WINDOW_MS) {
        this.repeats.delete(key);
      }
    }
  }

  /** summary は、同じ記録をまとめた行 */
  private emit(record: LogRecord, summary = false) {
    const date = record.time.slice(0, 10); // 時刻はその場所の時刻で書いているので、頭の10文字がその場所の日付
    const written = this.dir !== null && this.append(this.fileOf(date), toJsonLine(record));
    this.print(record, written, summary);
    // 書けなければ、日付は覚えない（次の記録で、もう一度その日の最初の記録として扱う）
    if (!written) return;
    if (date !== this.lastDate) {
      this.lastDate = date;
      this.newDayListener?.();
    }
  }

  /** 標準出力へ書く。DB につながらないあいだの失敗は、ファイルに書けたときだけ短くする */
  private print(record: LogRecord, written: boolean, summary: boolean) {
    const write = record.level === 'info' ? this.out : this.errOut;
    if (!written || !isDbDown(record)) {
      write(toReadableLine(record));
      return;
    }
    if (summary) return; // DB がつながったあとに遅れて出て、まだ切れているように見えるので、ファイルにだけ書く
    // 地点を読めなかった（DB がつながっても読み直さない）ことと、安全の失敗は、隠さずに1行で出す
    if (record.event === 'DB_UNREACHABLE' || record.context === 'safety') write(toReadableLine({ ...record, err: undefined }));
    this.noticeDbDown(this.now());
  }

  /** 「DB につながらない」を標準出力へ知らせる。続くあいだは、多くても1分に1行 */
  private noticeDbDown(now: Date) {
    if (this.dbDownNoticeAt && now.getTime() - this.dbDownNoticeAt.getTime() < DB_DOWN_NOTICE_MS) return;
    this.dbDownNoticeAt = now;
    const file = this.dir ? this.fileOf(localDate(now)) : '';
    this.errOut(`${localIso(now).slice(11, 23)} ERROR DB につながらない（Docker の postgres が起動しているか確かめる。詳しい記録: ${file}）`);
  }

  private fileOf(date: string): string {
    return path.join(this.dir ?? '', `${FILE_PREFIX}${date}${FILE_SUFFIX}`);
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

  /** 書けたかを返す */
  private append(file: string, line: string): boolean {
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf-8');
      this.failing = false;
      return true;
    } catch (e) {
      // 続けて失敗しているあいだは、知らせを1回だけにする（標準エラーが埋まらないように）
      if (!this.failing) this.errOut(`記録のファイルに書けません（標準出力にだけ出して続けます）: ${file}: ${errorToJson(e).message}`);
      this.failing = true;
      return false;
    }
  }
}
