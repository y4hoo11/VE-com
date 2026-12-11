// main/app.ts
// 本番の起動。組み立ては server.ts（シナリオのテストも同じものを使う）。
// 開発者向けの記録をファイルにも書くのは、本番の起動だけ（テストではファイルを作らない。docs/architecture.md の 11.5）
import "./logFiles"; // 一番最初に（ほかのモジュールを読み込むときの記録も、ファイルに残すため）
import { startBackend } from "./server";
import { settings } from "./settings";
import { logSink, makeLogFileCleanup } from "../shared/outbound/logging";
import { log } from "../shared/log";

// 日付が替わって、その日の最初の記録を書いたら、設定「ログの保存期間」を過ぎた日のファイルを消す（SETTINGS-118）。
// 起動した日も、最初の記録で消す。消し終わるのを、記録を書く処理は待たない
const deleteOldLogFiles = makeLogFileCleanup({
  sink: logSink,
  retentionDays: () => settings.queries.logRetentionDays(),
  log,
});
logSink.onNewDay(() => void deleteOldLogFiles());

const { httpServer, ready } = startBackend();

const PORT = process.env.PORT || 3001;

// DB の地点を読み終えてから受け付ける
void ready.then(() =>
  httpServer.listen(PORT, () => {
    log.info({
      event: "SERVER_STARTED",
      msg: `配車サーバが起動した（URL: http://localhost:${PORT}、API: http://localhost:${PORT}/api）`,
      detail: { port: Number(PORT) },
    });
  }),
);
