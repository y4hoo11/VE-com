// 開発者向けの記録（docs/architecture.md の 11.5）を、シナリオのテストで確かめる。
// backend を立てる前に、使い捨てのフォルダへ記録のファイルを書き始めさせ（本番は backend/logs。main/app.ts）、テストではそのファイルを読む。
// 本番と同じ書き方でファイルに書くので、ファイルに書く処理もテストを通る。
//   await eventually(() => expect(world.devLog.records()).toContainEqual(expect.objectContaining({ event: 'TASK_PROGRESS_IGNORED' })));
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogRecord } from '../../src/shared/outbound/jsonLineLogger';

export class DevLog {
  /** clear したときに、もう残っていた記録の数 */
  private mark = 0;

  private constructor(
    private readonly dir: string,
    private readonly sink: { stopFiles(): void; resetRepeats(): void },
  ) {}

  /** 使い捨てのフォルダに、backend の記録のファイルを書き始めさせる（backend を立てる前に呼ぶ） */
  static async start(): Promise<DevLog> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vecon-scenario-log-'));
    const { logSink } = await import('../../src/shared/outbound/logging');
    logSink.startFiles(dir);
    return new DevLog(dir, logSink);
  }

  /** ここまでに残った記録を、records から外す（テストごとに呼ぶ）。まとめている途中の失敗も忘れ、次のテストの1件目を全部書かせる */
  clear() {
    this.sink.resetRepeats();
    this.mark = this.readAll().length;
  }

  /** clear のあとに残った記録（古い順） */
  records(): LogRecord[] {
    return this.readAll().slice(this.mark);
  }

  /** ファイルに書くのをやめさせ、フォルダを消す（backend を止めたあとに呼ぶ） */
  close() {
    this.sink.stopFiles();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  // 日ごとのファイルを、日付の順に読む（テストの途中で日付が替わっても、続けて数えられる）
  private readAll(): LogRecord[] {
    return fs
      .readdirSync(this.dir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .flatMap((name) =>
        fs
          .readFileSync(path.join(this.dir, name), 'utf-8')
          .split('\n')
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line) as LogRecord),
      );
  }
}
