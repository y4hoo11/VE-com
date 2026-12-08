# 実機で本番として動かす手順

工場で、実機の車両を運行管理システムから動かすまでの手順。開発用の起動（`npm run dev`、`npm run db:seed`）との違いと、PC2 → PC1 → 車両の順番をまとめる。
車両側の細かい手順は、ここには写さない。`edge_ai/README.md`（PC1・ラズパイ）と `esp32_firmware/README.md`（ESP32）の該当する章を示す。

2026-12-09 に、AI が今のコードから書き出した。人間による実機での通し確認はまだ。

## 0. 全体の形

| どこで | 動かすもの | 使うポート |
|---|---|---|
| PC2（Windows） | DB（PostgreSQL）・中継（MQTT ブローカーの Mosquitto）を Docker で。運行管理システム（`backend`）と画面（`frontend`）を Node.js で | 3001（API）・4173（画面）・1883（中継）・5432（DB） |
| PC1（Windows） | ROS 2（Nav2・mission_manager・mqtt_bridge）と Zenoh ブリッジを Docker で | 7447（Zenoh）・5000（マーカー解析つき映像） |
| 車両 | ラズパイ（ROS 2 を Docker で）と ESP32-C3（足回り） | — |

- PC1 と PC2 は、今は1台の PC で兼ねてよい。`edge_ai/scripts/start_all.ps1` も1台で兼ねる形で書いてある
- 分けるときは、PC1 の `run_pc1.sh mqtt_host:=<PC2 の IP>` で中継の場所を教える（`edge_ai/README.md` の 2章）

## 1. 最初の1回だけやること

### 1-1. PC2

1. Node.js 22.22 以上、Docker Desktop、git を入れる
2. リポジトリを取ってきて、入れる

   ```powershell
   git clone https://github.com/y4hoo11/VE-com.git VE-con
   cd VE-con
   npm ci
   ```

3. `backend/.env.example` を `backend/.env` に写して、書き換える
   - `DATABASE_URL`：DB の接続先。パスワードは `docker-compose.yml` の `POSTGRES_PASSWORD` と同じにする
   - `JWT_SECRET`：ログインの印の署名に使う。見本の作り方で、長いランダムな文字列を作って書く。無いとサーバーが起動しない
   - `LOG_DIR`：開発者向けの記録（ログ）のファイルの置き場所。書かなければ `backend/logs`
4. DB と中継を起動する。`restart: always` なので、次からは Docker Desktop が起動すれば一緒に上がる

   ```powershell
   docker compose up -d postgres mosquitto
   ```

5. DB の形を作る：`npm run db:migrate`
6. 管理者を作る：`npm run user:create -w backend -- <名前> ADMIN`（パスワードは実行後に聞かれる。8文字以上）
   - **`npm run db:seed` は本番では使わない**。試しのタスク（task-001）、試しの車両（AGV-01）、パスワード `admin123` の管理者（`SEED_ADMIN_PASSWORD` を書かないとき）を入れてしまう
7. Windows のファイアウォールで、工場の端末から使うポートを許可する：TCP 3001・4173。PC1 を別の PC にするときは 1883 も

### 1-2. PC1

`edge_ai/README.md` の 2章のとおり。Zenoh を重ねて起動し、ファイアウォールで TCP 7447・5000 を許可する。
工場の LAN がインターネットにつながらないときは、同じ README の「時計を合わせる」で、PC1 を時計の基準にする。

### 1-3. 車両（1台ごと）

1. ESP32 にファームを書き込む：`esp32_firmware/README.md` の「書き込み」
2. ラズパイを準備する：`edge_ai/README.md` の 3章の「準備」
   - `edge_ai/docker/.env` の `PC1_IP` に PC1 の IP、`AGV_ID` に車両の ID（`AGV-` と英数字 1〜8 文字。例 `AGV-01`）を書く
   - 時計を PC1 に合わせる（同じ README の「時計を合わせる」）
3. 実機の調整をする：`edge_ai/README.md` の 4章（LiDAR の向き・速さ・舵角・ESP32 の中立・マーカー・カメラ・地点）。`esp32_firmware/README.md` の「最初に必ず確認するもの」も
4. 車両を運行管理システムに登録する
   - 今は、車両が定期報告を送ってくると、その ID で自動で登録される
   - 管理者が登録を待っている車両から選んで登録する形に作り直す予定（`spec/fleet-monitoring/vehicle-management.feature` の FLEET-115）。作り直したあとは、この手順で管理者が登録する

## 2. 毎回の起動（この順で）

1. **PC2：運行管理システム**。初めてと、更新したあとは、先に `npm run build` で組み立てる

   ```powershell
   npm start -w backend
   ```

   `SERVER_STARTED` と `MQTT_CONNECTED` が出れば、起動して中継につながっている
2. **PC2：画面**。別の窓で動かす。工場の端末からは `http://<PC2 の IP>:4173` で開く

   ```powershell
   npm run preview -w frontend -- --host
   ```

3. **PC1**：`docker exec -it ve_con_ros2 bash /workspace/ros2_ws/run_pc1.sh`
4. **車両**：電源を入れる。ラズパイの車両プログラムは、一度 `start_robot.sh` で起動しておけば、電源を入れ直しても自動で上がる
5. **つながったかを確かめる**：PC1 と PC2 を1台で兼ねているときは、`powershell -ExecutionPolicy Bypass -File edge_ai\scripts\start_all.ps1` で確かめられる
   - Docker の起動から、ラズパイ（`/agv/robot_info`）・ESP32・ジャイロ・PWM ボード・LiDAR まで、順に確かめて表示する。車は動かさない
   - このスクリプトは、3001 番が使われていないと、開発用の `npm run dev` を起動してしまう。手順 1 を先にやっておけば、起動しない
   - 2台に分けたときは使えない（PC1 でも DB と画面を起動しようとする）
6. **画面で確かめる**：管理者でログインし、車両がオンラインで出ていること

## 3. 止める（起動の逆の順）

1. 車両：走っていないことを画面で確かめてから、ラズパイで `bash edge_ai/scripts/start_robot.sh stop`
2. PC1：`run_pc1.sh` の窓で Ctrl+C
3. PC2：画面と運行管理システムの窓で Ctrl+C。DB と中継は止めなくてよい

## 4. 更新する

1. PC2：運行管理システムと画面を止めてから

   ```powershell
   git pull
   npm ci
   npm run build
   npm run db:migrate
   ```

   - `npm run db:status` で、DB に当たっていない更新が無いかを見られる
   - 更新の前に、DB の写しを取っておく。コンテナの中で写しを作り、PC2 に取り出す

     ```powershell
     docker exec ve_con_postgres pg_dump -U agv_admin -Fc -f /tmp/backup.dump agv_warehouse
     docker cp ve_con_postgres:/tmp/backup.dump .
     ```
2. PC1：`git pull` のあと、`run_pc1.sh` を起動し直す（起動のたびにビルドする）
3. ラズパイ：`git pull` のあと、`bash edge_ai/scripts/start_robot.sh`（コンテナを作り直す）
4. ESP32：ファームが変わったときだけ書き込み直す

## 5. 何かあったとき

- **開発者向けの記録**：`backend/logs/backend-YYYY-MM-DD.jsonl`（`LOG_DIR` を書いたときはそこ）。1行が1件の JSON。出来事の種類（`event`）で絞り込める。設定「ログの保存期間」（既定 90 日）を過ぎた日のファイルは、日付が替わった直後に消える
- **車両の記録・タスクの履歴**：画面で見る
- **ラズパイ**：`bash edge_ai/scripts/start_robot.sh logs`
- 起きうるトラブルと、そのとき何が残るかの一覧：`docs/troubles.md`
