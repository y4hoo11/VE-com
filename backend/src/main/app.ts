// main/app.ts
// 本番の起動。組み立ては server.ts（シナリオのテストも同じものを使う）。
// 開発者向けの記録をファイルにも書くのは、本番の起動だけ（テストではファイルを作らない。docs/architecture.md の 11.5）
import path from 'node:path';
import { startBackend } from './server';
import { settings } from './settings';
import { loggerFor, logSink, makeLogFileCleanup } from '../shared/outbound/logging';

const log = loggerFor('shared');

// 記録のファイルの置き場所（既定は backend/logs。src/main でも dist/main でも 2 つ上が backend）
logSink.startFiles(process.env.LOG_DIR || path.join(__dirname, '..', '..', 'logs'));

// 日付が替わって、その日の最初の記録を書いたら、設定「ログの保存期間」を過ぎた日のファイルを消す（SETTINGS-116）。
// 起動した日も、最初の記録で消す。消し終わるのを、記録を書く処理は待たない
const deleteOldLogFiles = makeLogFileCleanup({ sink: logSink, retentionDays: () => settings.queries.logRetentionDays(), log });
logSink.onNewDay(() => void deleteOldLogFiles());

const { httpServer } = startBackend();

const PORT = process.env.PORT || 3001;

httpServer.listen(PORT, () => {
  log.info({ event: 'SERVER_STARTED', msg: `配車サーバが起動した（URL: http://localhost:${PORT}、API: http://localhost:${PORT}/api）`, detail: { port: Number(PORT) } });
});
