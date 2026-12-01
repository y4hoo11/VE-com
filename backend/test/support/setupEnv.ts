// Vitest の setupFiles。テストのファイルを読み込む前に、globalSetup.ts が立てた DB とブローカーを環境変数に入れる。
// backend のコード（shared/config/database.ts・mqtt.ts）は、読み込んだ時点でこの環境変数につなぐ。
// dotenv は、すでにある環境変数を上書きしないので、backend/.env があっても開発用の DB にはつながらない
import { inject } from 'vitest';

process.env.DATABASE_URL = inject('testDatabaseUrl');
process.env.MQTT_BROKER_URL = inject('testMqttUrl');
process.env.JWT_SECRET ??= 'scenario-test-secret';
