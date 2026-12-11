// Vitest の setupFiles。テストのファイルを読み込む前に、globalSetup.ts が立てた DB とブローカーを環境変数に入れる。
// backend のコード（shared/config/database.ts・mqtt.ts）は、読み込んだ時点でこの環境変数につなぐ。
// backend は dotenv で backend/.env も読むが、dotenv はすでにある環境変数を上書きしない。そこで backend/.env.example に
// 書いてある値は全部ここで決めて入れ、手元の backend/.env の値がテストに混ざらないようにする（手元と CI で結果が変わらないように）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inject } from 'vitest';

process.env.DATABASE_URL = inject('testDatabaseUrl');
process.env.MQTT_BROKER_URL = inject('testMqttUrl');
process.env.JWT_SECRET = 'scenario-test-secret';
process.env.PORT = '0';
// 自動割り当ての定期の見回りは、テストの中では走らせない（1時間）。
// シナリオの「見回りを待たずに自動割り当てが走る」を、定期の見回りと見分けて確かめるため
process.env.AUTO_DISPATCH_INTERVAL_MS = '3600000';
// 地点は本物のもの（edge_ai/ros2_ws/src/agv_navigation/config）を、テストのファイルごとの一時フォルダーに写して読む。
// 運行管理システムは、地図のための地点のファイルが無ければ共通の waypoints.yaml を使わない（MAP-021）。demo_map には地図のためのファイルが無いので、
// 共通の waypoints.yaml の中身を demo_map のためのファイル（waypoints/demo_map.yaml）として置く（テストの Background の「demo_map の地点」）。
// 地点のファイルを消す・置き換えるテスト（MAP-021）は、この一時フォルダーの中だけを書き換える。手元の backend/.env の WAYPOINTS_DIR が混ざらないよう、ここで決める
const realWaypointsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../edge_ai/ros2_ws/src/agv_navigation/config');
const waypointsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-waypoints-'));
fs.cpSync(realWaypointsDir, waypointsDir, { recursive: true });
fs.copyFileSync(path.join(realWaypointsDir, 'waypoints.yaml'), path.join(waypointsDir, 'waypoints', 'demo_map.yaml'));
process.env.WAYPOINTS_DIR = waypointsDir;
process.env.SEED_ADMIN_PASSWORD = 'scenario-test-admin';
