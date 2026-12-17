// main/logFiles.ts
// 本番の起動で、開発者向けの記録をファイルにも書き始める（docs/architecture.md の 11.5）。
// app.ts の一番最初に import する。ほかのモジュールを読み込むときの記録（JWT_SECRET が無くて止まる、など）も、ファイルに残すため
import path from 'node:path';
import dotenv from 'dotenv';
import { logSink } from '../shared/outbound/logging';

dotenv.config(); // LOG_DIR を backend/.env に書いてもよいように、ほかより先に読む

// 記録のファイルの置き場所（既定は backend/logs。src/main でも dist/main でも 2 つ上が backend）
logSink.startFiles(process.env.LOG_DIR || path.join(__dirname, '..', '..', 'logs'));
