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

// 設定「ログの保存期間」を過ぎた記録のファイルを、起動したときと1日に1回消す（SETTINGS-116）
const DAY_MS = 24 * 60 * 60 * 1000;
const deleteOldLogFiles = makeLogFileCleanup({ sink: logSink, retentionDays: () => settings.queries.logRetentionDays(), log });
void deleteOldLogFiles();
setInterval(() => void deleteOldLogFiles(), DAY_MS).unref();

const { httpServer } = startBackend();

const PORT = process.env.PORT || 3001;

httpServer.listen(PORT, () => {
  log.info({ event: 'SERVER_STARTED', msg: `配車サーバが起動した（URL: http://localhost:${PORT}、API: http://localhost:${PORT}/api）`, detail: { port: Number(PORT) } });
});
