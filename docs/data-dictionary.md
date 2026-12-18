# データ辞書（AI が管理する）

DB の列・MQTT の項目・API の項目と、対応するドメインの言葉（`spec/glossary.md`）をまとめる（spec/README.md の 8.1）。
ドメインの言葉と DB の名前は一致するとは限らない。DB の都合で付けた名前を、ドメインの言葉として使わないための表である。

| 場所 | 項目 | 型 | 対応するドメインの言葉 | メモ |
|---|---|---|---|---|
| MQTT `agv/{id}/telemetry` | `status`・`battery`・`x`・`y`・`theta`・`mapId` | JSON | 定期報告（状態・電池・位置・向き・地図） | `status` の無いものは車体の安全装置から届く。`speed`・`locQuality`・`piTemp`・`note`・`queued` などは保存せず画面に流す。`paused`（一時停止中）は画面に流し、運行管理システムもメモリに覚える（現在地の設定を送るかどうかに使う） |
| MQTT `agv/{id}/task` | `taskId`・`status`・`phase`・`progress`・`message` | JSON | 進捗・段階 | `taskId: null` と `command`（`GOTO`・`RETURN_HOME`）はタスクではない移動 |
| MQTT `agv/{id}/emergency` | `code`・`reason`・`source` | JSON | 緊急停止の知らせ・異常の原因 | `code` が無ければ原因が分からない（`UNKNOWN`） |
| MQTT `agv/{id}/online` | `online` | boolean | 車両との接続が切れた知らせ | `false` は自律走行PC の遺言 |
| MQTT `agv/{id}/map` | `state`・`mapId`・`message` | JSON | 地図の切り替えの知らせ（保留・切り替え済み・固定・失敗） | `PENDING`・`CHANGED`・`LOCKED`・`FAILED` |
| MQTT `agv/{id}/path` | 点の並び | JSON | 予定の経路 | 保存しない |
| MQTT `agv/{id}/clearance` | `scan8`・`usFront` | JSON | 周りの物までの距離 | 保存しない。5Hz |
| MQTT `agv/{id}/command` | `action` / `type` | JSON | 車両への命令 | `TASK_ASSIGN`・`CANCEL_TASK`・`EMERGENCY_STOP`・`CLEAR_EMERGENCY`・`PAUSE`・`RESUME`・`CONFIRM`・`GOTO`・`RETURN_HOME`・`SET_POSE`・`MANUAL_DRIVE`。`type` と `action` の2通りが混ざっている |
| MQTT `agv/config/map` | `mapId` | JSON（retain） | 使用する地図を全車両に配る | |
| MQTT `agv/broadcast/stop` | ― | ― | 全台への緊急停止の知らせ | 運行管理システムは使っていない |
| API `POST /api/login` | `username`・`password` | JSON | ログイン | |
| API `/api/users` | ― | ― | 利用者の管理 | 管理者だけ |
| API `PUT /api/me/password` | `currentPassword`・`newPassword` | JSON | 自分のパスワードの変更 | |
| API `POST /api/tasks` | `title`（`name`）・`startLocation`・`targetLocation`・`priority`・`scheduledAt`・`autoAssign` | JSON | タスクを作る | |
| API `GET /api/tasks` | `view`（`active`・`done`）・`includeCancelled` | クエリ | 未完了・終わったものの一覧 | |
| API `GET /api/dispatch/auto`・`POST /api/dispatch/auto/run` | ― | ― | 自動割り当ての様子・自動割り当てを今すぐ動かす | |
| API `/api/vehicles` | `id`・`name`・`cameraUrl`・`camera2Url` | JSON | 車両の管理（登録・変更・削除） | |
| API `POST /api/vehicles/:id/test-online` | `online` | boolean | 手でつながっている扱い・通信断にする【仮】 | |
| API `GET /api/logs` | `vehicleId`・`level`・`from`・`to`・`q`・`limit`・`offset` | クエリ | 車両の記録の絞り込み | 全件数はヘッダー `X-Total-Count` |
| API `/api/change-requests`（`/review`・`/withdraw`・`/apply`） | `key`・`value`・`reason`・`effect`・`safetyRule`・`pledged`・`decision`・`comment`・`signature` | JSON | 申請・審査・取り下げ・反映 | 一覧の各申請に `approvals`（承認した人数）・`approvalsNeeded`（要る人数）を付けて返す |
| API `GET /api/change-requests/open` | `settingKey`・`settingLabel`・`status`・`requestedByName`・`createdAt` | JSON | 処理中の申請（項目・状態・申請者だけ） | 全員に返す。ほかの人の申請の中身は返さない |
| API `GET /api/settings` | `changes`（項目ごとの `byName`・`at`） | JSON | 最後に変えた人と変えた日時 | 表 `system_settings` の `updated_by_user_id`・`updated_at`。変えた人が消されていれば `byName` は null |
| API `POST /api/settings/direct` | `key`・`value`・`reason`・`signature` | JSON | 直接の変更 | 理由が空なら既定の文 |
| API `GET /api/change-requests/waiting-count` | `count` | JSON | 対応を待つ申請の件数 | 管理者でなければ 0。利用者 ID で数える |
| API `GET /api/notices`・`POST /api/notices/read` | `kind`・`settingLabel`・`before`・`after`・`by`・`comment`・`ids` | JSON | 申請のお知らせ・読んだ印 | 自分あてのものだけ。30 日以内でまだ読んでいないもの |
| Socket.IO `vehicle_command` | `vehicleId`・`type` | JSON | 移動の命令・一時停止・再開・積み降ろし完了 | |
| Socket.IO `manual_drive_start`・`manual_drive`・`manual_drive_end` | `vehicleId`・`linear`・`angular` | JSON | 手動操縦 | |
| Socket.IO `manual_emergency_stop`・`acknowledge_emergency` | `vehicleId` | JSON | 緊急停止・緊急状態の解除 | |
| Socket.IO `session:replaced`・`unauthorized` | ― | ― | ログアウト | |
| Socket.IO `change-requests:review-requested` | `requestId`・`settingLabel`・`rank`・`requestedByName` | JSON | 審査を待つ申請が来た知らせ | 申請した人を除く管理者の端末にだけ |
| Socket.IO `change-requests:apply-requested` | `requestId`・`settingKey`・`settingLabel`・`requestedValue` | JSON | 反映を待つ申請がある知らせ | 承認した管理者の端末にだけ |
| Socket.IO `notices:new` | `GET /api/notices` の1件と同じ | JSON | 申請のお知らせ | 受け取る本人の端末にだけ |
| Socket.IO `tasks:changed`・`vehicles:changed`・`vehicle:update`・`vehicle:path`・`vehicle:clearance`・`users:changed`・`settings:changed`・`change-requests:changed`・`system:status` | ― | ― | ログインしている全員の端末に知らされる | |
| DB `VehicleLog` | `level`・`message`・`details` | `INFO`・`WARN`・`ERROR`・JSON | 車両の記録（お知らせ・警告・異常）・技術の詳細 | `details` は管理者（保守）にだけ見せる予定（docs/architecture.md の 11.4） |
| DB `TaskHistory` | `status`・`note` | ― | タスクの履歴 | |
| DB `tasks.reissued_from_task_id` | ― | TEXT | 再発行の元のタスク | |
| DB `setting_notices` | `user_id`・`kind`・`request_id`・`read_at` | `REJECTED`・`APPLIED` | 申請のお知らせ（不承認・設定が変わった）・読んだ印 | 中身は申請から作る。作ってから 30 日たったものは消す |
