# VE-con の設計（AI が管理する）

> 状態: 案（2026-11-30）。

この文書は、作り直しの**出発点となる設計**をまとめたもの。AI が管理し、作り直しを進めながら直す。人間が読む必要はない。

- **README** と書いたら `spec/README.md` のこと。用語は README の1章にある
- **人間が決めること（仕様）は、この文書には書かない。** 仕様は `spec/` にあり、人間に確認・連絡するときの決まりは README の 10章にある
- 設計を変えた理由は、PR の説明とコミットのメッセージに書く。この文書には**今の姿だけ**を書く
- 設計を書く文書は、この1つだけにする。ファイルや部品ごとの設計（役割と、なぜそうしたか）は、コードのコメントに書く。作り直しが進んだら、部品ごとの細かい話はコメントへ移し、この文書は複数のファイルにまたがる設計だけにする（README の 8.2）

## 10. 境界づけられたコンテキスト

今のコードから見えるまとまりは次のとおり。

| コンテキスト | 中身 | 種類 | 今の場所 |
|---|---|---|---|
| **運行管理**（dispatch） | タスク、割り当て（手動・自動）、割り当ての順番 | **中核** | `packages/domain/src/dispatch/`、backend の `dispatch/`（全部を `application/`・`inbound/`・`outbound/` に分けた。12章）、frontend の `features/dispatch/` |
| **安全**（safety） | 緊急停止、ラッチする原因と自動で戻る原因の分類、解除の手順、再起動したあとの復元 | **中核**。安全に直結する | `packages/domain/src/safety/`、backend の `safety/`（`application/`・`inbound/`・`outbound/` に分けた。12章）、`frontend/src/features/fleet-monitoring/VehicleDetail.tsx` の `RECOVERABLE`、`frontend/src/shared/store/data.ts` の `LATCHED`、ROS の `safety.py` |
| **車両の状態監視**（fleet-monitoring） | telemetry の受信、ハートビートとオフラインの判定、車両の状態の写し、やりかけの移動、車両の登録、車両の記録の一覧 | 支援 | `packages/domain/src/fleet-monitoring/`、backend の `fleet-monitoring/`（`application/`・`inbound/`・`outbound/` に分けた。12章）、frontend の `features/fleet-monitoring/` |
| **遠隔操作**（remote-operation） | 手動操縦（占有・タイムアウト・速さの上限）、一時停止・地点への移動・位置合わせなどの単発の命令 | 支援 | `packages/domain/src/remote-operation/`、backend の `remote-operation/`（`application/`・`inbound/`・`outbound/` に分けた。12章） |
| **車両制御**（vehicle-control） | タスクの進め方（phase）、安全ガード、自己位置、走行 | **中核**。車両の状態遷移の本体はここにある | `edge_ai/ros2_ws/src/*`、`esp32_firmware/` |
| **設定と承認**（settings） | 設定項目の一覧、値のチェック、変更の申請、承認の数のルール | 支援 | `packages/domain/src/settings/`、backend の `settings/`（`application/`・`inbound/`・`outbound/` に分けた。12章）、frontend の `features/settings/`・`shared/store/data.ts`・`shared/api/demo.ts` |
| **地図**（map） | 地図、地点、地点名 → 座標 | 支援 | `edge_ai/ros2_ws/src/agv_navigation/maps`・`config`、`packages/domain/src/map/`、backend の `map/`（`application/`・`inbound/`・`outbound/` に分けた。12章）、frontend の `features/map/`・`shared/store/map.ts`（ルートの `map/` は生成スクリプトと写し） |
| **認証**（auth） | ログイン、セッション、利用者 | 汎用。DDD を重く当てはめない | backend の `auth/`（`application/`・`inbound/`・`outbound/` に分けた。domain は作らない。12章）、frontend の `features/auth/` |

**役割による許可（だれが何をしてよいか）は、認証ではなく各コンテキストのルールとして書く。** 例：「L3 の設定は管理者でも申請と2人の承認が必要」は設定と承認のルール、「閲覧者は車両を操作できない」は遠隔操作のルール。

今の置き方（backend）：

- **役割で中身が変わるルール**は、各コンテキストの domain・application に置いた（例：L3 は直接変えられない `canChangeDirectly`、申請の一覧を全部見られるのは管理者だけ `seesAllChangeRequests`、自分の申請は承認できない `decideReview`。最後の管理者は消せない は認証の `manageUsers.ts`）
- **「この操作を呼べる役割」の一覧**（HTTP のルートごと）は、今は `main/routes.ts` に並べ、認証の `requireRole`（`auth/inbound/middleware.ts`）が「並べた役割に入っているか」だけを見る。ユースケースより前に 403 を返す（前と同じ順番。ユースケースに移すと、入力のチェックの 400 と 403 の順番が変わる操作がある）。一覧を1か所で読めるので、まず全部のルートをここにそろえた
- Socket.IO で受ける命令の役割（遠隔操作・安全）は、各コンテキストの入口と domain にある（`remote-operation/inbound/socketHandlers.ts` など）
- 一覧を各コンテキストの domain に移すのは、frontend と共有するとき（12.1。画面のボタンを出すかと同じ表を使う）にまとめて行う

### 10.1 コンテキストの関係

```text
                    設定と承認 ──（設定値）──┬──> 運行管理
                                            ├──> 安全
                                            └──> 車両制御（MQTT で配る）
  車両制御 ──（telemetry・進捗・緊急停止の通知：MQTT）──> 車両の状態監視 ──（車両の状態の写し）──> 運行管理・安全・遠隔操作
  運行管理・安全・遠隔操作 ──（命令：MQTT）──> 車両制御
  地図 ──（配り方はまだ決めていない）──> 運行管理・画面
```

- 設定項目ごとに「どのコンテキストが使うか、どう届けるか」を決める。届け先のない項目の扱いは、まだ決めていない
- コンテキストをまたぐ約束（MQTT の形、地図の配り方、緊急停止の原因コードの分類）は `spec/contracts/` に書く（10.3）

### 10.2 車両の状態は「写し」として扱う

backend の Vehicle は、運行管理が自由に状態を変えるエンティティではない。**車両が報告した事実の写し**に、サーバー側の印（ラッチした緊急停止、手動操縦中など）を足したもの。

- 今は `Vehicle.status` を書き換える場所が7か所以上ある（telemetry の受信、緊急停止、切断、ハートビートの途切れ、割り当て、取り消し、緊急解除、画面からの直接変更）。しかも割り当ての判断に使う状態の一部は、DB ではなく複数のサービスのメモリにある
- そこで、車両の状態の表は「命令で移る表」ではなく、**「届いた事実 → 写しをどう更新するか」の表**として書く（README の 5章の書式で、出来事の列が「届いた事実」になる）
- 写しを更新するのは車両の状態監視だけにする。運行管理・安全・遠隔操作は、問い合わせ口から読むだけ
- 車両の状態遷移の本体（タスクの phase など）は車両制御（`mission.py`）にあり、その表は `spec/vehicle-control/` に書く

### 10.3 contracts（コンテキストの間の約束）

今の状態：

- ルートの `shared/src/agvProtocol.ts`（MQTT の形を TypeScript の型で書いたもの）は、どこからも import されていない。ルートの `shared/` は workspaces に入っていない（`backend/src/shared/`・`frontend/src/shared/` とは別物）
- backend は同じ形を `backend/src/shared/types/index.ts` に別に書き、受け取った JSON は型を確かめずに使っている
- ROS 側で命令を解釈しているのは、中継の `mqtt_bridge.py` ではなく `mission.py`（`handle_command`）と `mission_manager.py`
- 命令の見分け方が `type`（TASK_ASSIGN）と `action`（それ以外）の2通りある

案（まだ決めていない。車両側の担当との合意が要る）：

- 約束は **言語に依存しない形式（JSON Schema または AsyncAPI）** で `spec/contracts/` に書く
- そこから、TypeScript の型と実行時のチェック、Python のチェックを生成する
- backend と ROS の両方で、約束どおりに送受信できるかを確かめる契約テストを入れる
- 緊急停止の原因コードと、ラッチするかどうかの分類も contracts に置く（今は backend と frontend に、表し方を変えて3か所ある）

**進める順番**：まず**今の形をそのまま** Schema に書き起こす。受け付ける形を厳しくすること、`type` と `action` の見分け方をそろえることは、通信の形を変えることになるので、車両側の担当に伝えてから、仕様の変更として行う。

## 11. 層と依存の向き（オニオン／ヘキサゴナルアーキテクチャ）

外側は、**入口**（inbound）と**出口**（outbound）に分ける。技術ではなく、**どちらが処理を始めるか**で分ける。外から始まる処理を受けるのが入口、application が外を呼ぶのが出口。たとえば HTTP の応答は外へ出ていくが、処理を始めたのは外（画面）なので入口に入る。

| 層 | 中身 | VE-con での例 |
|---|---|---|
| **入口**（inbound） | 外から始まる処理を受ける。受け取って、ユースケースを呼ぶ | HTTP（Express）、Socket.IO で受ける命令、**MQTT の受信** |
| **出口**（outbound） | application が外を呼ぶ。application のポートを実装する | Prisma、**MQTT の送信**、Socket.IO の通知、時計 |

MQTT と Socket.IO は、受信が入口、送信が出口と、両方に出てくる。一般的な呼び方では、入口はプレゼンテーション層（inbound adapter）、出口はインフラ層（outbound adapter）に近い。ただしその名前だと「MQTT はインフラ」のように技術でまとめてしまい、受信・送信・業務のルールが1か所に混ざりやすい（前の `mqttService.ts` と `socketService.ts` がその形だった。今は MQTT の受信の土台 `shared/mqttInbox.ts` と Socket.IO のサーバー `shared/socketServer.ts` だけを shared に残し、受信・送信・知らせは各コンテキストの入口・出口に分けた）。そのため、この文書では向きを表す名前を使う。

```text
外側    入口  … HTTP・Socket.IO・MQTT の受信     ──（呼ぶ）──────────┐
        出口  … Prisma・MQTT の送信・             ──（ポートを実装する）──┐
                Socket.IO の通知・時計                              │  │
                                                                 ▼  ▼
内側    application … ユースケース ／ ポート（出口の口。interface）
                          │（呼ぶ）
                          ▼
中心    domain      … エンティティ・値・状態遷移・ルール。何にも依存しない
```

- **依存は、いつも外から内への一方向。** application は Prisma や MQTT を直接呼ばない。application が「保存する口」「送る口」「時計の口」（ポート）を定め、出口がそれを実装する（依存性の逆転）。だから application と domain は、偽の出口に差し替えてテストできる
- 図の矢印は、入口と出口から内側への依存だけを描いている。外側には、ほかに**起動**と**契約**（contracts）がある
- **起動**だけは全部に依存してよい（組み立てる役なので）。ここに業務のルールは書かない
- **contracts** は、入口と出口が MQTT の形を確かめるために使う。domain と application は contracts を知らない（入口で domain の型に直す）
- テストは、コードから見て一番外側（何に頼ってもよいが、コードはテストに頼らない）。置き場所は、単体テスト（domain・application・入口・出口）は確かめるファイルの隣に `*.test.ts`、外から確かめるシナリオのテストは `backend/test/scenarios/<コンテキスト>/`（12章・16.1）

| 層 | 置くもの | 置かないもの | テスト |
|---|---|---|---|
| domain | エンティティ、値、状態遷移、割り当ての決め方、承認の数のルール。理由は**コード**で返す（画面の文言は返さない） | DB・MQTT・HTTP・時計・ファイル・`console`・画面の文言 | 単体テスト＋プロパティベーステスト＋変異テスト（今は知らせるだけ。下限は点数を見てから決める。17章） |
| application | ユースケース。domain を呼び、ポート越しに保存・送信・通知する。トランザクションの範囲を決める | SQL、MQTT のトピック名、HTTP の形、画面の文言 | ポートを偽物に差し替えたテスト＋変異テスト（報告だけ。しきい値は置かない。今は層に分けるまで一時的に外している（14章）） |
| 入口 | HTTP（Express）、Socket.IO で受ける命令、MQTT の受信。形のチェック → ユースケースを呼ぶ | 業務のルール、役割による許可の判断、画面の文言 | 出し方の関数の単体テスト（11.3）、API テスト（つながりの確認だけ）、契約テスト |
| 出口 | ポートの実装：Prisma のリポジトリ、MQTT の送信、Socket.IO の通知、時計 | 業務のルール、画面の文言 | 必要な分だけ結合テスト |

**画面の文言は、frontend だけで作る。** backend は、どの層も技術の値（コードと、文に入れる値）だけを返し、保存する。frontend の表示の層が、言葉の表（`spec/glossary.md` の言葉）を引いて文に直す。

- 応答のエラーは `{ code: 'BAD_TRANSITION', from: 'PENDING', to: 'IN_PROGRESS' }` のように返す。日本語の文は返さない
- 保存する記録（タスクの履歴・車両の記録・待ちの理由）も、コードと値で保存する。表示するたびに今の言葉で文にするので、言葉を変えても古い記録に古い言葉が残らない
- 理由：backend のテストはコードを確かめるだけになり、言葉を変えても壊れない。言葉の表が frontend の1か所にまとまり、別名が生まれにくい
- 開発者向けの記録（`console` など）は、技術の語のまま書いてよい
- 今の backend は、サービスや割り当ての決め方（`vehicleBlocker` など）が日本語の文を作り、文のまま保存している。リファクタリングで、この形に移す
- 画面は、車両が知らせに付けてくる説明の文（緊急停止の理由の文など）を、ふだんの表示に使わない。コードを言葉の表で直して出す。説明の文は記録の「技術の詳細」に入れる（11.4）

### 11.1 トランザクションと非同期の処理

今のコードで、次の問題が見つかっている（`@バグ` の候補）。「状態」の列が「直した」のものは、層に分けたところだけ直した（12.0）。運行管理（dispatch）・安全（safety）・車両の状態監視（fleet-monitoring）・遠隔操作（remote-operation）は全部層に分けた。

| 問題 | 場所 | 起きうること | 状態 |
|---|---|---|---|
| ロックを取る順番が逆 | 前は 割り当て：車両 → タスク、取り消し・状態の手動の変更：タスク → 車両 | デッドロック（実行中のタスクの中止と、手で完了・失敗にするのが同時に起きたとき。シナリオのテストで起きることを確かめた） | **直した**：運行管理でロックを取るのは、割り当て（`dispatch/application/assignTask.ts`）・取り消し（`cancelTask.ts`）・状態の手動の変更（`updateTask.ts`）の3つで、どれも 車両 → タスク。取り消しと手動の変更は、担当の車両をロックせずに読み → 車両 → タスクの順にロック → 担当が変わっていたら何も書かずにやり直す（5回で諦めて 500）。車両からの進捗はロックせず、条件付きで書く。作成・再発行は新しい行を作るだけ（再発行は元のタスクをロックしない）。ほかのコンテキストにタスクと車両を両方書き換える所は無い。車両の状態監視は、車両を削除するときに車両の行をロックする（`fleet-monitoring/outbound/prismaFleet.ts`。車両のロック → 受け持ちのタスクを数える → 削除（外部キーで タスクの担当を外す）の順）。定期報告で写しを書くときは、前と同じくトランザクションにせず、ロックもしない（トランザクションにすると、Prisma の待ち時間の上限（maxWait 2秒・timeout 5秒）で定期報告が捨てられうるため）。外から確かめるテストは `backend/test/scenarios/dispatch/lock-order.test.ts` |
| 命令が「届かなくても気にしない」送り方（QoS 0） | 命令の送信（`*/outbound/mqtt*Commands.ts`。地図だけ QoS 1） | TASK_ASSIGN や EMERGENCY_STOP が届かなくても分からない | **一部直した**：中止（CANCEL_TASK）は QoS 1（`dispatch/outbound/mqttVehicleCommands.ts`。二重に届いても害が無い）。割り当て（TASK_ASSIGN）は QoS 0 のまま：QoS 1 は「最低1回」なので同じ命令が二重に届きうるが、車両の `mission.py` は、終えた（取り消した）あとに遅れて届いた同じ taskId の TASK_ASSIGN を捨てずに、同じ運搬をもう一度走り出すため。**車両の側で同じ命令の2回目を捨てられるようになったら、TASK_ASSIGN も QoS 1 にする**（車両側の担当との相談が要る）。ほかの命令（EMERGENCY_STOP・CLEAR_EMERGENCY・手動操縦・単発の命令）は QoS 0 のまま（`safety/outbound/mqttSafetyCommands.ts`・`remote-operation/outbound/mqttRemoteCommands.ts`）。緊急停止は、QoS 0 のまま、車両が異常停止中を知らせてくるまで 1000 ミリ秒ごとに送り直す（FLEET-036・037。`safety/application/estopRetry.ts`） |
| DB を更新したあとに命令を送り、送れなかったときの手当てがない | `dispatch/application/assignTask.ts`・`cancelTask.ts` | タスクは ASSIGNED なのに、車両は知らない | 残っている（outbox などは、届かなかったときの動きを人間に決めてもらってから） |
| 状態を、読んだときの状態を確かめずに書き換える | 前は 取り消し・割り当て・状態の手動の変更の車両の状態、緊急解除、定期報告、テスト用のオンライン切り替え | 同時に起きた書き込みを上書きする | **直した**（層に分けた4つのコンテキスト）：緊急解除は「異常停止中のときだけ」待機中に戻す（`releaseIfInEmergency`。読んだあとに車両が別の状態を知らせていたら書かず、画面にも知らせない）。定期報告は、前と同じくロックせずに今の状態を読んで写す（同じ車両の定期報告は MQTT の受信の列で1つずつ走るので、定期報告どうしは食い違わない。運行管理の書き込みとの間は前と同じ）。テスト用の切り替えは「読んだ状態のときだけ」書き、変わっていたら読み直す（5回で諦めて 500）。通信断にするのは「見張る状態で、最後の定期報告が古いときだけ」「通信断・異常停止中でないときだけ」（前と同じ）。車両から異常が届いたら、どの状態からでも異常停止中にする（届いた事実なので条件を付けない）。定期報告で異常以外が届いたら、解除の操作が要る原因でも忘れて写すのは今の動きのまま（#63 で FLEET-009 が @ready になった。入れるときにここを直す）。運行管理：タスク・車両の状態は「今の状態が X のときだけ」書き換える（`changeStatusIf`・`assignIfPending`・`updateIf`）。車両からの進捗は「終わっていないときだけ」（`reportProgressIfUnfinished`。読んだあとに取り消されていたら書かない） |
| 今の時刻を、あちこちで `new Date()` で読む | 前は 運行管理のあちこち | 時間が条件のテストが書けない | **直した**（層に分けたところ）：時計のポート（`shared/application/clock.ts`）から読む。application で `Date.now()`・引数なしの `new Date()` を使うと ESLint が止める（`backend/eslint.config.mjs`。domain と同じ） |
| MQTT の受信処理が、同じ車両の分も並行に走る | 前は `mqttService.ts` | 届いた順番と処理の順番がずれる | **直した**：`shared/mqttInbox.ts` が、種類ごとに決めた渡し方で処理する（下の「MQTT の受信の列」）。DB を使う分は車両ごとに1列で届いた順に処理する（`shared/keyedSerialQueue.ts`。ほかの車両の分は並行に走る。1件が失敗しても列は止めない）。**緊急停止は列に入れない**（列で待たせると、DB が遅い・車両の行がロックされている間にラッチが立たず、割り当てなどが断られないため。外から確かめるテストは `backend/test/scenarios/safety/emergency.test.ts` の「定期報告が DB で待たされていても」） |
| 再起動したあと、緊急停止のラッチの一部をログの文字列から復元している | `safety/application/emergencyLatch.ts`（読み直しのルールは `packages/domain/src/safety/emergency.ts`、記録の読み方は `safety/outbound/prismaSafety.ts`） | 再起動直後に、割り当て側だけラッチを知らない時間がある | 残っている |

直し方は AI が決める。ただし、動きが変わる判断（緊急停止の命令が届かなかったときにどうするか など）は、人間に決めてもらう。例は README の 9章にある。

設計の方針（細かい決定の理由は PR の説明とコミットに書く）：

- application に **UnitOfWork のポート**（トランザクションとロック。`shared/application/unitOfWork.ts`、Prisma での実装は `shared/outbound/prismaUnitOfWork.ts`）を置く。「ロックしたあと、最新のデータで domain の判断をもう一度呼ぶ」（`dispatch/application/assignTask.ts` の `check`）を、正式なやり方にする
- 状態の更新は、すべて **「今の状態が X のときだけ」の条件付き更新**にする
- ロックを取る順番を1つに決める：**いつも車両 → タスク**（`dispatch/application/ports.ts` の先頭に書いてある）
- 命令の送信は、**outbox**（送る予定を DB に書き、別の処理が確実に送る）にするか、telemetry の taskId と DB を突き合わせて直す仕組みを入れる（届かなかったときの動きは、人間に決めてもらう。README の 9章）
- MQTT の受信は、**車両ごとに1列で**処理する。ただし、待たせてはいけないもの・DB を使わないものは列に入れない（`shared/mqttInbox.ts`。渡し方は各コンテキストの入口が決め、`main/server.ts` が登録する）：

  | 種類 | 渡し方 | 理由 |
  |---|---|---|
  | 緊急停止（agv/{id}/emergency） | **列に入れず、届いたらすぐ**ラッチを立てる（`safety/inbound/emergencyReceiver.ts`）。DB に書く・画面に知らせる順番は前の `mqttService.ts` と同じ（ラッチ → 異常停止中にする → 記録 → 画面）。その車両の列でまだ始まっていない定期報告は捨てる | 前に届いた定期報告の DB の処理を待たないため。捨てるのは、緊急停止より前の状態で異常停止中を上書きしないため（走っている1件は止めない。前と同じ） |
  | 障害物の距離（clearance。5Hz）・経路（path） | 列に入れず、届いたらすぐ画面に流す | DB を使わない。前と同じ |
  | 定期報告（telemetry） | 届いたその場で、メモリだけを触る（やりかけの移動を覚える・異常以外が届いたら異常の原因を忘れる）。DB に写すのは列で、**まだ始まっていない古い分は捨てて最新の1件だけ**残す | 原因を忘れるのを列で待たせると、あとから届いた緊急停止のラッチを、前に届いた報告が消してしまうため。写しは最新が分かればよいため |
  | タスクの進捗・接続状態・地図の切り替えの結果 | 列で、届いた順に1つずつ（捨てない） | 順番が意味を持ち、1件ずつが記録に残るため |

  列の1件ごとに**時間切れ（10秒）**がある：返ってこない処理は待たずに次へ進む（その処理は止めずに走らせたまま。記録に残す）。
  列の長さに**上限は付けない**：定期報告は最新の1件だけになり、緊急停止・障害物の距離・経路は列に入らないので、たまりうるのは数の少ないもの（進捗・接続状態・地図）だけで、これは捨ててはいけないため（上限で捨てると記録が抜ける）。時間切れがあるので、列は止まり続けない
- 緊急停止のラッチは、ログではなく専用のテーブルに持つ
- 通知（Socket.IO）は、ユースケースが返す**ドメインイベント**（`dispatch/application/events.ts`）を、入口が受け取って publish し、`main/dispatch.ts` で組み立てた購読者が送る（画面への知らせは `dispatch/outbound/socketDispatchNotifier.ts`。タスクを作った・再発行した・変えた、車両が空いた、車両からの進捗でタスクが終わったら、自動割り当てをやり直す）。運行管理の中は全部この形。ほかのコンテキストからのきっかけもイベントにした（前の `dispatchTrigger.ts` は消した）：車両の状態監視の `VehicleStatusReported`（定期報告で状態が変わった）、遠隔操作の `ManualDriveEnded`（手動操縦が終わった）、設定と承認の `SettingsChanged`（`settings/application/events.ts`。購読者は `main/settings.ts`（画面）・`main/map.ts`（地図を配る `ActiveMapChanged`）・`main/dispatch.ts`）。`main/dispatch.ts` が自動割り当ての見回りを始めるときに購読する。安全・車両の状態監視・遠隔操作も同じ形（`*/application/events.ts`。購読者は `main/<コンテキスト>.ts`。コンテキストをまたぐ購読（Web からの緊急停止で手動操縦を止める）は `main/remoteOperation.ts`）
- **backend は1つだけ動かす。** 次の状態をメモリに持っているので、2つ動かすと食い違う。再起動すると消える（緊急停止のラッチだけは、ログから一部を戻している）

  | 状態 | 場所 | 再起動したとき |
  |---|---|---|
  | ログインの番号（後からのログインで前を無効にする） | `auth/outbound/inMemoryLoginSessions.ts` | 消える。次のリクエストのトークンを今のログインとして覚え直す |
  | 手動操縦の占有 | `remote-operation/outbound/inMemoryDriveSessions.ts` | 消える |
  | やりかけの移動（地点へ移動など） | `fleet-monitoring/outbound/inMemoryStores.ts` の `InMemoryPendingMoves`（`main/shared.ts` で1つ作り、安全と運行管理も読む） | 消える |
  | 一時停止中か | `fleet-monitoring/outbound/inMemoryStores.ts` の `InMemoryPaused`（`main/shared.ts` で1つ作り、遠隔操作も読む） | 消える（次の定期報告で戻る） |
  | 進捗の前回の値（同じ内容を何度も書かないため） | `dispatch/application/taskProgress.ts` | 消える。次の進捗をもう一度書く |
  | 自動割り当ての待ちの理由 | `dispatch/inbound/autoDispatchScheduler.ts` | 消える。次の見回りで作り直す |
  | 受け取りが確かめられず割り当て待ちに戻したタスクと、戻した時刻（DISPATCH-028・029） | `dispatch/application/assignAck.ts` | 消える。そのあとその車両から届く進捗は、担当でない車両の進捗として無視し、開発者向けの記録に警告を残す（DISPATCH-076）。戻すかどうか（DISPATCH-027）は DB の履歴の時刻で決めるので、消えない |
  | 取り消し・手で完了・失敗にして中止の命令を送ったタスクと、送った時刻・中止の知らせが届いたか（DISPATCH-039〜042・105〜107。1 時間で忘れる） | `dispatch/application/cancelAck.ts` | 消える。そのあとその車両から届く実行中・取り消し済みの進捗は、終わったタスクの進捗として黙って無視する（届いていない警告も出ない）。取り消したあとの完了の知らせ（DISPATCH-043）は DB だけで決めるので、消えても完了にする |
  | 緊急停止のラッチ | `safety/outbound/inMemoryEmergencyCauses.ts`（覚え方は `safety/application/emergencyLatch.ts`） | ログの文字列から一部を戻す（上の表の問題。#63 で SAFETY-001〜004 が @ready になった：再起動しても時間がたっても、解除されるまで覚えておく） |
  | 地点の一覧 | DB に持つ地点（管理者が直した地図）は `map/application/waypointEditing.ts`、まだ直していない地図は `map/outbound/yamlWaypointFiles.ts` | 起動のときに DB から読み直す（地点を引くのは同期なので、DB の中身を覚えておく。spec/map/waypoint-editing.feature）。読めなければ、読めるまで 5 秒ごとに読み直す（`map/inbound/waypointReloadWatcher.ts`。MAP-103）。ファイルは読み直す |
  | 【仮】テスト用に手動でオンラインにした車両 | `fleet-monitoring/outbound/inMemoryStores.ts` の `InMemoryTestOnline` | 消える。その車両は telemetry が無ければオフラインになる |
  | 緊急停止を送り直している車両と、最後に送った時刻（FLEET-036・037） | `safety/application/estopRetry.ts` | 消える。送り直しは止まり、画面の赤い帯も消える（解除待ちの緊急停止〈ラッチ〉は上の行のとおり） |
  | 一時停止を送った車両と、送った時刻（REMOTE-072・073） | `remote-operation/application/pauseWatch.ts` | 消える。再起動の前に送った一時停止は、10 分たっても警告しない |
  | MQTT の受信の列（まだ処理していないメッセージ） | `shared/mqttInbox.ts`・`shared/keyedSerialQueue.ts` | 消える（たまっていた分は処理されない） |

  メモリの状態のほかにも、2つ動かすと困ることがある：見回り（オフライン検知・自動割り当て・割り当てと中止の受け取り・手動操縦のタイムアウト・緊急停止の送り直し・一時停止の警告）のタイマーが両方で走る。自動割り当ての「今走っている」の排他がプロセスごと。画面への通知（Socket.IO）が、同じプロセスにつながった画面にしか届かない。MQTT の受信を両方が処理する

  このうち、消えてよいものと DB に移すものを決める（手動操縦の占有・やりかけの移動・緊急停止のラッチは動きが変わるので、人間に確認する。README の 9章）

### 11.2 依存の向きのチェックは段階的に入れる

前のコードには、循環依存（`mqttService` ↔ `socketService`）と、逆向きの依存（services が controllers を import する）があった（backend の既知の違反は、安全・車両の状態監視・遠隔操作を層に分けたときに 0 件になった。controller のファイルが無くなったので、ファイル名で逆向きを見る仮のルール `services-not-to-controllers` は消した）。dependency-cruiser を入れた初日に全部を止めると何も通らないので、**今ある違反を一覧として登録し、新しい違反だけを止める**。違反の一覧は、作り直しが進むたびに減らす。

依存のルールは2つに分ける。

| ルール | 中身 |
|---|---|
| **原則のルール** | 層とパスの対応（`packages/domain/**`、`*/application/**`、`inbound/`、`outbound/`、`packages/contracts`）／「domain は何にも依存しない」「依存は外から内への一方向」「domain と application は contracts に依存しない」（README の 1章）。application は「行ってよい先だけを許す」書き方（`application-only-to-allowed`：`@ve-con/domain`・同じコンテキストの application・`shared/application` だけ。ほかのコンテキスト・ライブラリ・Node の組み込みも止める） |
| **コンテキストごとのルール** | どのコンテキストがどれを使ってよいか |

違反の一覧は、dependency-cruiser の既製の機能（既知の違反の一覧）で持つ。減らすのは自由、増やすと CI が止める。どちらのルールも AI が管理する。

- ルールは `dependency-cruiser.rules.cjs`（ルート）に書き、backend・frontend・`packages/domain` の各ワークスペースが読む。原則のルールは層のフォルダの名前で効くので、層に分けるまでは何も止めない
- コンテキストごとのルールは、今は決まっているものだけ：`shared-not-to-contexts`（shared はどのコンテキストの中にも依存しない）、`features-not-to-app`（frontend の features は app に依存しない）。どのコンテキストがどれを使ってよいかは、層に分けるときに決めて足す

### 11.3 入口で、何を外に出すかを決める

frontend には、全従業員がそれぞれの端末から入る。**送った時点で、その利用者には見えている**（画面で隠しても、ブラウザーの開発者ツールで見える）。見せてはいけないものは、入口で外す。

入口は2つに分ける。

| 部品 | 中身 | テスト |
|---|---|---|
| ハンドラー | Express・Socket.IO とのつなぎ。受け取る → ユースケースを呼ぶ → 出し方の関数に渡す。判断は持たない | API テストで、つながっているかを数本だけ |
| 出し方の関数（presenter） | 純粋な関数。何を外に出すかの判断はすべてここに置く（例: `toTaskView(task, role)`、`toErrorResponse(result)`） | 単体テスト。役割と場合を網羅する |

出し方の関数で守ること：

- **出す項目を一つずつ選ぶ。** DB から読んだものを丸ごと広げて返さない（項目が増えたときに、黙って外へ出ないように）
- **役割で見せない情報は、ここで外す。** 例: 閲覧者に返す形には、メール・カメラの URL を入れない。役割ごとの形を単体テストで固定する
- **返してはいけないもの**：内部のエラーの詳細（例外のメッセージ・スタック・SQL）、つなぎ先と鍵（MQTT・DB の接続先、認証キー、自律走行PC の IP）、認証の情報（パスワードのハッシュ、セッション、署名の鍵）。「どんな入力でも、返す形にこれらが入らない」をプロパティベーステストで確かめる
- **想定外の例外は、決まったコード（`INTERNAL`）だけを返す。** 詳しい中身は開発者向けの記録に残す

### 11.4 記録（ログ）は、読む人で分ける

| | 車両の記録・タスクの履歴 | 開発者向けの記録 |
|---|---|---|
| 置き場所 | DB（`VehicleLog`・`TaskHistory`） | サーバーのコンソール・ログファイル |
| 読む人 | オペレーター・現場の担当・保守の担当（画面で見る） | 開発者 |
| 目的 | 何が起きたかを知り、現場で対応する。あとから、欠陥が無かったことを示す | 不具合の原因を調べる。車両の記録に入らないトラブル（`docs/troubles.md`）では、あとから欠陥が無かったことを示す |
| 言葉 | 画面の言葉（`spec/glossary.md`）。frontend が文にする | 技術の語のまま |
| 画面に返すか | 返す（入口の出し方の関数を通す。11.3） | 返さない |

- **車両の記録・タスクの履歴は、コードと値で保存する**（例: `{ level: 'WARN', code: 'HEARTBEAT_LOST', vehicleId: 'AGV-01' }`）。frontend が言葉の表で文にする。言葉を変えても、古い記録まで今の言葉で出る
- **技術の詳細は、別に持つ。** 部品の名前（ESP32・LiDAR など）、車両が付けてくる説明の文、内部のコードは、記録の「技術の詳細」に入れる。保守に必要なため捨てない
- **技術の詳細は、役割で見せる相手を絞る。** 管理者（保守の役割を作るなら、その役割も）にだけ返す。オペレーター・閲覧者には返さない。入口の出し方の関数で外し、単体テストで固定する（11.3）
- 開発者向けの記録にも、パスワード・鍵・トークンは書かない
- 今は、車両の記録・タスクの履歴を文のまま保存している。リファクタリングで、コード・値・技術の詳細を保存する形に変える（**DB の形の変更なので、チームへの連絡が要る**）。それより前の記録は、文のまま表示する

### 11.5 開発者向けの記録の形

（2026-12-07 の案。書き先と口の形は 2026-12-08 に人間が決めた。どのトラブルを記録するかは `docs/troubles.md`）

開発者向けの記録は、**ファイルには1件を1行の JSON で書く**。あとから、時刻・車両・タスク・出来事の種類で絞り込めるようにするため。標準出力には、同じ中身を人が読める1行で出す（開発中にターミナルで読むため。絞り込みにはファイルを使う）。ただし、DB につながらないあいだの失敗は、標準出力では短くする（下の「DB につながらないあいだの標準出力」）。

```json
{"time":"2026-12-07T10:00:00.123+09:00","level":"warn","event":"HEARTBEAT_LOST","context":"fleet-monitoring","vehicleId":"AGV-01","msg":"AGV-01 の定期報告が 5 秒届いていないので、通信断にした"}
```

| 項目 | 中身 | 必ず入れるか |
|---|---|---|
| `time` | 書いた時刻。ISO 8601、ミリ秒と時差付き | 必ず |
| `level` | `error`・`warn`・`info` のどれか（下の表） | 必ず |
| `event` | 出来事の種類。英大文字と `_`。車両の記録にも残す出来事は、車両の記録と同じコードにする | 必ず |
| `context` | どのコンテキストが書いたか（`dispatch`・`safety` など。10章） | 必ず |
| `vehicleId`・`taskId`・`userId` | 関わる車両・タスク・利用者 | 関わるときは必ず |
| `msg` | 何が起きたかを日本語で1文。技術の語のままでよい | 必ず |
| `err` | 例外の名前・文・スタック | 例外があるとき |
| `detail` | そのほかの値 | 任意 |

`level` の分け方：

| level | 当てはまるもの | 例 |
|---|---|---|
| `error` | 人が手を入れないと直らない | DB につながらない、地点のファイルを読めない |
| `warn` | 運行管理システムが受け流したが、続くなら人が見る | 担当でない車両からの進捗を無視した、知らせの処理が時間切れになった |
| `info` | 状態が変わった・起動した・止まった | 起動した、車両が通信断から戻った、タスクを割り当てた |

車両の記録にも残す出来事は、車両の記録と同じ重さにする（たとえば、通信断になった `HEARTBEAT_LOST` は、車両の記録で警告なので `warn`）。

決まり：

- `console` に直に書かない。`shared/application/logger.ts` の口を通す（テストで、何が書かれたかを確かめられるようにするため）。ESLint の `no-console` で止める
- 同じ出来事は、どこで書いても同じ `event` にする。`msg` の言い回しで探さない
- パスワード・鍵・トークン・ログインの要求の中身は書かない（11.4）
- 仕様（`.feature`）には、開発者向けの記録の文を書かない。外から分かるのが記録だけの場面では、「開発者向けの記録に `event` が残る」とだけ書く
- 開発者向けの記録は、全部を標準出力とファイルの両方に書く（標準出力だけは、DB につながらないあいだの失敗を短くする。下の「DB につながらないあいだの標準出力」）。ファイルは設定「ログの保存期間」を過ぎたら消す。それ以上の管理の仕組みは作らない（`docs/troubles.md` の「集め方」）。車両の記録に入らないトラブルでは、この記録で欠陥が無かったことを示す
- ログインの失敗には、実在する利用者のときだけ `userId` を書く。打たれた名前は書かない（パスワードを名前の欄に打ち間違えることがあるため）

口と書き先：

```ts
// shared/application/logger.ts
export interface LogEntry {
  event: LogEvent; // shared/application/logEvents.ts の一覧から選ぶ
  msg: string;
  vehicleId?: string;
  taskId?: string;
  userId?: string;
  err?: unknown;
  detail?: Record<string, unknown>;
}
export interface Logger {
  info(entry: LogEntry): void;
  warn(entry: LogEntry): void;
  error(entry: LogEntry): void;
}
```

| 決めたこと | ほかにあり得た案 | 理由 |
|---|---|---|
| `event` は一覧（`logEvents.ts`）から選ぶ型にする | 自由な文字列 | 打ち間違えると、同じ出来事が別の `event` に分かれる。一覧の型なら、型のチェックで止まる |
| `context` を付けた口は、コンテキストごとの `log.ts`（`src/dispatch/log.ts` など。`src/shared/log.ts` は shared と main の分）が1つずつ作る。入口・出口はそこから import し、application には main がそれを渡す（2026-12-08 に人間が決めた） | 書く側で毎回 `loggerFor('dispatch')` と書く。main から全部に渡す | コンテキストの名前を書くのが、コンテキストごとに1か所になる。ほかのコンテキストの `log.ts` を使ったり、`loggerFor` を直接使ったりしたら、依存のチェック（`log-only-own-context`・`context-log-via-log-ts`。CI で回る）で止まる。main から全部に渡すより、入口・出口の作り方を変えずに済む |
| ファイルは日ごとに分ける（`backend/logs/backend-2026-12-08.jsonl`。置き場所は環境変数 `LOG_DIR` で変えられる） | 1本にし、大きさで分ける | 保存期間を過ぎたら、日付で選んでファイルごと消すだけで済む |
| 1件ずつ書き終えてから次へ進む（同期） | ためて、まとめて書く | 運行管理システムが落ちる直前の行まで残り、止まった時刻（`docs/troubles.md` の T-03）を示しやすい。定期報告は記録しないので件数は少なく、運行を待たせない |
| 自前で書く | pino などのライブラリ | 形はこの節で決まっていて、日ごとのファイルと保存期間で消すだけなら短く書ける。依存も増えない |

- 古いファイルは、日付が替わってその日の最初の記録を書いたときに消す（消すためのタイマーは持たない。ずっと動かし続けても1日1回、日付が替わった直後に走る。SETTINGS-118）。日数は、main が設定「ログの保存期間」を読む関数を渡す。記録を書く処理は、消し終わるのを待たない
- ファイルに書けないとき（ディスクが埋まったなど）は、標準出力にだけ出して続ける。記録のせいで運行を止めない
- **同じ失敗（例外の付いた記録）の繰り返しは、書き先で1分ごとにまとめる**（2026-12-08 に人間が決めた）。同じ失敗とは、重さ・コンテキスト・`event`・車両・タスク・利用者・`msg`・例外の文・`detail` が全部同じもの。最初の1件は全部書き、続くあいだは1分ごとに、同じ `event` で `detail` に `repeated`・`from`・`to`（何回・いつからいつまで）を足した1行だけ書く（利用者・例外の名前と文も残す。スタックは最初の1件だけ）。1分間1回も起きなければまとめるのをやめ、次はまた最初の1件として書く。**例外の付いていない記録（緊急停止・命令を送ったこと・状態の変化など）は、まとめずに毎回書く**（2件目の緊急停止を取りこぼさないため）。止まるとき（終わった・落ちた）は、まとめた分を書いてから止まる。DB が止まったときに、定期報告の失敗などでファイルが埋まらないようにしつつ、途中で落ちても、最後の行から1分以内の幅で、いつまで続いたかを示せるようにするため
- `err` は、名前・文・コード（あれば）・スタックにして書く

#### DB につながらないあいだの標準出力

（2026-12-13 に人間が決めた。`shared/outbound/jsonLineLogger.ts`）

DB が起動する前に運行管理システムを起動すると、見回りや地図の読み込みが、それぞれスタック付きで同じ原因の失敗を書く。ターミナルが埋まり、ほかの記録が読めなくなるので、標準出力でだけ短くする。**ファイルには、今までどおり全部をスタック付きで書く。**

対象は、例外の文が次のどちらかを表す記録だけにする。パスワードの間違い・テーブルが無いなど、待っても直らない DB の失敗は、今までどおり全部を標準出力に出す。

- DB のサーバーに届かない（`Can't reach database server`）
- DB が起動・停止の途中（`the database system is starting up`・`is shutting down`・`is not yet accepting connections`）

| 対象の記録 | 標準出力 |
|---|---|
| 下の1つ以外（見回り・API の失敗・起動のときに地点を読めなかった `DB_UNREACHABLE` など） | 1件ずつは出さない。代わりに「DB につながらない」という知らせを1行出す。続くあいだは、多くても1分に1行 |
| `safety` の記録（緊急停止の処理の失敗など） | スタックを省いた1行で出す。安全に関わる失敗を隠さないため |

- 知らせの行には、原因（DB が起動しているかを確かめること）と、詳しい記録のファイルの場所を書く
- 対象の記録について「同じ記録が N 回続いた」とまとめた行は、ファイルにだけ書く。DB がつながったあとに遅れて出て、まだ切れているように見えるため
- ファイルに書けないとき・書き始める前は、短くせず、全部を標準出力に出す。記録がどこにも残らなくなるのを防ぐため

起動したときの例：

```text
17:44:08.069 ERROR DB につながらない（Docker の postgres が起動しているか確かめる。詳しい記録: C:\…\backend\logs\backend-2026-12-12.jsonl）
17:44:08.084 INFO shared SERVER_STARTED 配車サーバが起動した（URL: http://localhost:3001、API: http://localhost:3001/api） {"port":3001}
```

### 11.6 数と、生きているかの確かめ方

（2026-12-08 の案。人間がまだ決めていない。何を数えるかは `docs/troubles.md` の「気づく・数える」）

数は、開発を速くするためのもの。欠陥が無かったことを示すのは記録（11.4・11.5）で、数ではない。なので優先度は低で、記録を足したあとに入れる。

運行管理システムは工場の PC 1台で動くので、**道具を足さず、自前で軽く持つ**。あとで OpenTelemetry などの道具に移せるよう、数の名前はその決まり（小文字と `.`、単位は名前の外）に合わせる。

- **数の元は、開発者向けの記録（11.5）にする**。数えたい出来事は、必ず `event` 付きで記録に書く。記録をファイルに残せば、再起動で消えた数も、あとから記録から数え直せる。同じ失敗の繰り返しは1分ごとにまとめて書く（11.5）ので、記録の行の数ではなく、まとめた行の `detail.repeated` を足して数える（まとめていない行は1回）
- **今の数は、運行管理システムの中にも持つ**。起動してからの数を持ち、管理者だけが読める口（`/api/metrics`）で JSON にして返す。再起動すると 0 に戻る（起動した時刻も一緒に返す。起動した時刻は、今 `/api/version` が返している `SERVER_INFO.startedAt` を使い回す）
- **`/api/health` は、生きているかだけを返す**。誰でも呼べるので、数や車両の ID は返さない。今返している「DB・中継につながるか」のままにする。外から見張る仕組みを入れるなら、その仕組みがこれを呼ぶ

| 名前 | 中身 | 単位 | トラブル |
|---|---|---|---|
| `mqtt.disconnects` | 中継から切れた回数 | 回 | T-05 |
| `mqtt.disconnected.duration` | 中継から切れていた長さの合計 | 秒 | T-05 |
| `db.errors` | DB の操作が失敗した回数 | 回 | T-06 |
| `inbound.timeouts` | 車両からの知らせの処理が時間切れになった回数（車両ごと） | 回 | T-12 |
| `inbound.duration` | 車両からの知らせ1件の処理にかかった時間（直近の最大と平均） | ミリ秒 | T-12 |
| `waypoints.loaded` | 読んだ地点の数と、最後に読めた時刻 | 件 | T-13 |
| `auth.login.failures` | ログインの失敗の回数（合計。名前は入れない） | 回 | T-14 |

T-08（進まないタスク）と T-18（記録の量）は、何分・何件でおかしいとするかが決まってから足す。

## 12. ディレクトリ構成（TypeScript 側）

```text
packages/
  domain/              … 純粋な TypeScript。依存なし
    dispatch/          … task.ts, vehicle.ts, assignment.ts（割り当ての決め方）, lifecycle.ts（編集・再発行・進捗のルール）
    safety/            … emergency.ts（緊急停止の原因の分類、ラッチと解除のルール、記録からの読み直し）
    fleet-monitoring/  … vehicleCopy.ts（車両の状態の写しの更新規則、通信の途切れ）, vehicleRegistration.ts
    remote-operation/  … manualDrive.ts（占有・速さ・タイムアウト）, vehicleCommand.ts（単発の命令）
    settings/          … settingItems.ts（設定項目の一覧・今の値の読み方）, validation.ts（値のチェック）, approvals.ts（承認の数・申請のルール）
    map/               … mapId.ts（地図の名前）, waypoints.ts（地点の読み方と引き方）
  contracts/           … spec/contracts/ から生成した型と実行時のチェック（案。まだ決めていない）
backend/src/
  dispatch/
    application/       … ユースケース（1つの操作に1ファイル）, ports.ts, events.ts
    inbound/           … 入口：HTTP・Socket.IO で受ける命令、MQTT の受信、見回りのタイマー、presenters.ts
    outbound/          … 出口：Prisma のリポジトリ、MQTT の送信、Socket.IO の通知
    wording.ts         … 【仮置き】言葉の表（frontend へ移すまで）
  safety/ …
  fleet-monitoring/ …
  remote-operation/ …
  settings/ …
  map/ …
  auth/ …
  main/                … 起動（全部を組み立てる。コンテキストごとに dispatch.ts など）、設定の読み込み
  shared/
    application/       … UnitOfWork・時計・開発者向けの記録・車両の記録のポート
    outbound/          … UnitOfWork の Prisma での実装、時計、記録、車両の記録の書き手、役割を選んでベルに知らせる口（socketNotices.ts。DB には残さない）
    socketServer.ts    … Socket.IO のサーバーと認証（命令の受け方・知らせの中身は各コンテキスト）
    mqttInbox.ts       … MQTT の購読と受信（車両ごとに1列。緊急停止・障害物の距離・経路は列に入れない。受け取り口は各コンテキスト）
backend/test/
  scenarios/           … シナリオのテスト（外の窓口だけを通す。16.1）。<コンテキスト>/<feature の名前>.test.ts
  support/             … シナリオのテストの道具（本物の DB とブローカーを立てる。API・車両・画面の代わり）
frontend/src/
  app/                 … 起動と画面の枠（App.tsx・Shell.tsx・Modals.tsx）
  features/            … 名前は backend のコンテキストにそろえる（dispatch, fleet-monitoring, map, settings, auth …）
    dispatch/
      model/           … 表示の判断（hooks）。単体テスト＋変異テスト
      ui/              … 画面の部品。判断は持たない
  shared/ui/           … ボタンなどの共通部品、デザイントークン
```

**今の姿：backend は全部のコンテキスト（運行管理・安全・車両の状態監視・遠隔操作・設定と承認・地図・認証）を層に分けた（12.0）。** frontend の model・ui はまだ。

層に分けたところ（ファイルごとの役割は、各ファイルの先頭のコメント）：

| 層 | 場所 | 中身 |
|---|---|---|
| domain | `packages/domain/src/dispatch/` | `task.ts`（タスクの状態、取り消しの判断 `decideCancel`）、`vehicle.ts`（車両の状態、取り消し・手で終わらせたあと待機中に戻すか）、`assignment.ts`（割り当ての決め方。理由はコードで返す）、`lifecycle.ts`（優先度の丸め、状態が変わったときの日時、手で変えてよい遷移と編集できる状態 `decideTaskEdit`、再発行 `decideReissue`、進捗を受け付けるか `decideProgress`）。単体テストは隣の `*.test.ts` |
| application | `backend/src/dispatch/application/` | `ports.ts`（ポート。ロックの順番もここに書く）、`events.ts`（ドメインイベント）、`assignTask.ts`（割り当ての書き込み。手動と自動の両方）、`assignTaskManually.ts`（手動の割り当て）、`runAutoDispatch.ts`（自動割り当てを1回）、`cancelTask.ts`（取り消し）、`createTask.ts`（作成）、`updateTask.ts`（編集・状態の手動の変更）、`reissueTask.ts`（再発行）、`taskProgress.ts`（車両からの進捗）、`taskQueries.ts`（一覧・1件）、`recordVehicleLog.ts`（コミット後の車両の記録）。単体テストは隣の `*.test.ts`、ポートの偽物は `fakes.testing.ts` |
| 出口 | `backend/src/dispatch/outbound/` | `prismaDispatchRepositories.ts`（リポジトリと、トランザクションの外で読む口）、`mqttVehicleCommands.ts`（命令。QoS 1）、`socketVehicleLog.ts`（車両の記録）、`socketDispatchNotifier.ts`（イベント → 画面への知らせ）、`otherContexts.ts`（ほかのコンテキストのメモリの状態・地点・設定の値〈`makeDispatchSettings`〉） |
| 入口 | `backend/src/dispatch/inbound/` | `taskHandlers.ts`（GET/POST /api/tasks・GET/PATCH /api/tasks/:id・POST /api/tasks/assign・POST /api/tasks/:id/reissue）、`cancelTaskHandler.ts`（DELETE /api/tasks/:id）、`autoDispatchHandlers.ts`（GET /api/dispatch/auto・POST /api/dispatch/auto/run）、`taskProgressReceiver.ts`（MQTT の agv/{id}/task。`shared/mqttInbox.ts` は、`main/server.ts` が登録したこの口を、車両ごとに1列で呼ぶだけ）、`autoDispatchScheduler.ts`（見回りのタイマーときっかけ、待ちの理由を持つ）、`presenters.ts`（出し方の関数）。HTTP の値を読む `httpParams.ts` は `shared/` に移した |
| 起動 | `backend/src/main/dispatch.ts` | 運行管理を組み立てる（出口をポートに差し、ユースケース・入口・イベントの購読者を作る）。`routes.ts`・`server.ts` はこれを使う |
| domain（安全） | `packages/domain/src/safety/` | `emergency.ts`（自動で戻る原因の一覧 `RECOVERABLE_EMERGENCY_CODES`、原因を足す・解除で残す・ラッチがあるか・立て直しを許すか、記録からの読み直し `restoreEmergencyCauses`、解除してよいか `decideRelease`、一時停止のままにするか）。backend の今の分類のまま（frontend との食い違いは 12.1） |
| application（安全） | `backend/src/safety/application/` | `emergencyLatch.ts`（原因を覚えて答える。ほかのコンテキストの問い合わせ口）、`reportEmergency.ts`（車両からの緊急停止）、`requestEmergencyStop.ts`（Web からの緊急停止）、`releaseEmergency.ts`（解除）、`estopRetry.ts`（緊急停止を、異常停止中になるまで送り直す。FLEET-036・037）、`ports.ts`・`events.ts` |
| 出口・入口（安全） | `safety/outbound/`・`safety/inbound/` | 出口：`prismaSafety.ts`（車両の状態・原因を読み直す記録）、`mqttSafetyCommands.ts`（QoS 0 のまま）、`inMemoryEmergencyCauses.ts`、`safetyVehicleLog.ts`、`socketSafetyNotifier.ts`。入口：`emergencyReceiver.ts`（MQTT の agv/{id}/emergency）、`socketHandlers.ts`（manual_emergency_stop・acknowledge_emergency）、`estopRetryWatcher.ts`（0.1 秒ごとの見回り）、`presenters.ts` |
| domain（車両の状態監視） | `packages/domain/src/fleet-monitoring/` | `vehicleCopy.ts`（定期報告 → 写しの状態 `telemetryStatusUpdate`、やりかけの移動、通信の途切れ（5秒）、接続が切れたときに変えない状態、テスト用の切り替え、地図の切り替えの結果の重さ）、`vehicleRegistration.ts`（ID・表示名・カメラの URL） |
| application（車両の状態監視） | `backend/src/fleet-monitoring/application/` | `receiveTelemetry.ts`（定期報告。届いたその場でメモリだけ触り、列の中で写す。トランザクションにしない）、`detectOffline.ts`（通信の途切れ）、`vehicleDisconnected.ts`（PC1 の遺言）、`reportMapSwitch.ts`、`manageVehicles.ts`（登録・編集・削除・テスト用の切り替え）、`fleetQueries.ts`、`ports.ts`・`events.ts` |
| 出口・入口（車両の状態監視） | `fleet-monitoring/outbound/`・`fleet-monitoring/inbound/` | 出口：`prismaFleet.ts`、`fleetVehicleLog.ts`、`inMemoryStores.ts`（やりかけの移動・テスト用のオンライン）、`socketFleetNotifier.ts`。入口：`mqttReceivers.ts`（telemetry・online・path・clearance・map）、`offlineWatcher.ts`（1秒ごとの見回り）、`httpHandlers.ts`（/api/vehicles・/api/logs）、`presenters.ts` |
| domain（遠隔操作） | `packages/domain/src/remote-operation/` | `manualDrive.ts`（速さの上限、占有 `occupiedBy`、操縦してよいか `decideDrive`、タイムアウト `decideDriveTimeout`）、`vehicleCommand.ts`（命令を読む `readVehicleCommand`、送ってよいか `decideVehicleCommand`） |
| application・出口・入口（遠隔操作） | `backend/src/remote-operation/` | application：`manualDrive.ts`（手動操縦。時計のポートでタイムアウトを決める）、`sendVehicleCommand.ts`、`pauseWatch.ts`（一時停止が 10 分続いたら警告する。REMOTE-072・073）、`ports.ts`・`events.ts`。出口：`mqttRemoteCommands.ts`（QoS 0 のまま）、`prismaRemoteVehicles.ts`、`inMemoryDriveSessions.ts`、`remoteVehicleLog.ts`、`socketRemoteNotices.ts`。入口：`socketHandlers.ts`（vehicle_command・manual_drive_start・manual_drive・manual_drive_end・切断）、`manualDriveWatcher.ts`（0.2 秒ごとの見回り）、`pauseWatcher.ts`（1 秒ごとの見回り）、`presenters.ts` |
| 起動（安全・車両の状態監視・遠隔操作） | `backend/src/main/` | `safety.ts`・`fleetMonitoring.ts`・`remoteOperation.ts`（組み立て）、`shared.ts`（分け合う出口：車両の記録の書き手・やりかけの移動）、`eventBus.ts`。`server.ts` が Socket.IO の命令と MQTT の受信を各コンテキストの入口につなぐ |
| domain（設定と承認） | `packages/domain/src/settings/` | `settingItems.ts`（設定項目の一覧 `SETTING_ITEMS`・今の値 `settingValues`・電池のしきい値 `opsSettings`・使う地図・自動割り当ての ON/OFF）、`validation.ts`（値のチェック。電池の順番は今の値を引数で受ける。画面とデモも使う）、`approvals.ts`（承認の数 `approvalsNeeded`、申請・承認・取り下げ・反映・直接の変更の判断、申請の状態の名前）。承認の数は frontend との食い違いが残る（12.1） |
| application・出口・入口（設定と承認） | `backend/src/settings/` | application：`settingsQueries.ts`（今の値・申請の一覧。ほかのコンテキストの問い合わせ口）、`submitChangeRequest.ts`・`reviewChangeRequest.ts`・`withdrawChangeRequest.ts`・`applyChangeRequest.ts`・`changeSettingDirectly.ts`、`settingChanges.ts`（値のチェックと書いたあとのイベント）、`ports.ts`・`events.ts`。出口：`prismaSettings.ts`（DB のキーの表もここ）、`socketSettingsNotifier.ts`。入口：`httpHandlers.ts`（/api/settings・/api/change-requests）、`presenters.ts`。文は `wording.ts` |
| domain・application・出口・入口（地図） | `packages/domain/src/map/`・`backend/src/map/` | domain：`mapId.ts`・`waypoints.ts`。application：`waypointQueries.ts`（地点名 → 座標。運行管理が使う）、`distributeActiveMap.ts`（使う地図を配る）。出口：`yamlWaypointFiles.ts`（地点のファイルの読み込みと読み直し）、`mqttMapPublisher.ts`（QoS 1・retain）。入口：`activeMapPublishing.ts`（MQTT につながるたびに配る） |
| application・出口・入口（認証） | `backend/src/auth/` | 汎用なので domain は作らない（10章）。application：`login.ts`（ログイン・トークンの確認 `makeAuthenticate`）、`manageUsers.ts`、`userInput.ts`（利用者の値のルール）、`ports.ts`。出口：`prismaUsers.ts`、`bcryptPasswords.ts`、`jwtTokens.ts`、`inMemoryLoginSessions.ts`、`authConfig.ts`。入口：`httpHandlers.ts`、`middleware.ts`（`requireAuth`・`requireRole`）。文は `wording.ts` |
| 起動（設定と承認・地図・認証） | `backend/src/main/` | `settings.ts`・`map.ts`・`auth.ts`。向きは 設定と承認 ← 地図 ← 運行管理（設定の値・地点を関数で渡す）、遠隔操作 ← 認証（手動操縦中か） |
| 共通 | `backend/src/shared/` | `application/`：`unitOfWork.ts`・`clock.ts`・`logger.ts`・`vehicleLog.ts`（ポート）、`logEvents.ts`（開発者向けの記録の出来事の種類の一覧）。`outbound/`：`prismaUnitOfWork.ts`・`systemClock.ts`・`jsonLineLogger.ts`・`logging.ts`（開発者向けの記録の書き先。11.5）・`logEntries.ts`（API・画面の命令が失敗したときの記録の中身を作る）・`prismaVehicleLogWriter.ts`（実装。車両の記録の画面への知らせ log:new もここ）。`log.ts`（shared と main の開発者向けの記録の口。各コンテキストにも `log.ts` を1つずつ置く。11.5）、`socketServer.ts`（Socket.IO のサーバーと認証。確かめ方は main/ から渡す）、`mqttInbox.ts`・`keyedSerialQueue.ts`（MQTT の受信。車両ごとに1列）、`systemStatus.ts`（接続状態の知らせ）、`httpParams.ts`。全コンテキストで使う |

- **言葉の表は仮置き**：domain と application はコードで返し、`backend/src/dispatch/wording.ts` が今までと同じ日本語の文にする（応答・履歴・車両の記録）。frontend へ移すのは、応答と DB の形が変わるので別の PR（11章・12.0）
- 層に分けていないもの：backend には無い（frontend の model・ui はまだ）
- 全コンテキストにまたがるものは `shared/` に置く：backend は通信の土台（`socketServer.ts`・`mqttInbox.ts`）と共通のポート・出口だけ（前の `mqttService.ts`・`socketService.ts` は各コンテキストへ分けた。依存のチェックの既知の違反は 0 件）。frontend は `shared/store/`（`store.ts`・`data.ts`・`map.ts`）・`shared/api/demo.ts`・`shared/ui/ui.tsx` を仮置きしている（frontend の shared はコンテキストを使っていない）
- frontend の `Drawer.tsx`（車両・タスク・記録のパネル）は、車両の詳細のページが使うので `features/fleet-monitoring/` に置いた
- テストの置き場所：シナリオのテストは `backend/test/scenarios/<コンテキスト>/`（今は `dispatch/` の5つの feature の `@done` を、DISPATCH-020 を除いて全部）。単体テストは、確かめるファイルの隣に `*.test.ts` で置く。domain の単体テストは `packages/domain`（`npm test -w @ve-con/domain`）、application の単体テストは `application/` の隣。時間が条件の DISPATCH-020（3秒ごとの見回り）は、見回りのタイマーを偽物にした `dispatch/inbound/autoDispatchScheduler.test.ts` で確かめている（16.1 の「時計」）


### 12.0 層に分ける順番

- 層に分ける前に、そのコンテキストのシナリオのテストを外から確かめる形（16章）にしておく。層に分けているあいだは、外から呼ばれる窓口（HTTP の API・MQTT のメッセージ・DB の形）を変えない。形を変えたいときは、仕様の変更として別の PR にする
- **最初は試しに、運行管理（dispatch）のうち「自動割り当て」と「タスクの取り消し」を通しで層に分けた（2026-12-02。済み）。** 今の姿は 12章、足し方は 12.3
  - **かかった時間**：AI（1つのエージェント）で、読み始めから確かめ終わるまで約30分（2026-12-02 の 10:09〜10:40。shared の UnitOfWork・時計・記録のポート、domain の割り当ての決め方の移動、application の3つのユースケース、出口と入口、組み立て、単体テスト、文書）。そのうちシナリオのテスト（1回 20〜50 秒）と変異テストを回して待つ時間が約10分
  - **残りの見積もり（目安）**：次からは土台（UnitOfWork・時計・イベント・言葉の表の置き方）があるので、1つのまとまり（ユースケース 2〜3 個）あたり 20〜40 分。運行管理の残り（手動の割り当て・状態の手動の変更・内容の編集・進捗の受信・作成・再発行）は 1〜2 時間。安全（`emergencyState.ts`・`socketService.ts` の解除の手順）と車両の状態監視（`mqttService.ts` の受信）は、shared に混ざった入口・出口をほどくので、それぞれ 1〜2 時間。遠隔操作・設定と承認・地図・認証は、それぞれ 30 分〜1 時間。人間の確認（11.1 の動きが変わる直し）を待つ時間は入れていない
- **運行管理の残り（一覧・1件・作成・手動の割り当て・状態の手動の変更と編集・再発行・車両からの進捗）も層に分けた（2026-12-02。済み）。運行管理は全部層に分かれた**
  - **かかった時間**：AI（1つのエージェント）で約20分（2026-12-02 の 10:41〜11:01。domain の lifecycle.ts、application の6つのユースケース、入口・出口、組み立て、MQTT の受け取り口、単体テスト、PR #70 のレビューの指摘の直し（手動の変更のロックの順番とそのシナリオのテスト、TASK_ASSIGN を QoS 0 に戻す、依存のチェックを許す先だけにする、application の時計の ESLint、記録の失敗でイベントを落とさない など）、文書）。そのうちシナリオのテスト（1回 約20秒。最後に3回くり返す）を回して待つ時間が約3分。見積もり（1〜2 時間）よりかなり短かった
- **安全・車両の状態監視・遠隔操作も層に分けた（2026-12-02。済み）。** shared に仮置きしていた `mqttService.ts`・`socketService.ts` をほどき、通信の土台だけを shared に残した。先に、今の動きを外から固定するシナリオのテスト（`backend/test/scenarios/fleet-monitoring/`・`safety/`・`remote-operation/`・`settings/`。FLEET の @未確認 のシナリオと「（今の動き）」）を書いてコミットし、それを変えずに通しながら分けた
  - **かかった時間**：AI（1つのエージェント）で約1時間（2026-12-02 の 11:05〜11:20 ごろに今の動きのテストを書き始め、使える量の上限で止まって、14:41〜15:25 に残りのテスト・domain・application・入口・出口・組み立て・単体テスト・#63 の取り込み・文書）。そのうちシナリオのテスト（1回 約25秒。最後に3回くり返す）と変異テスト（domain・backend で約5分）を回して待つ時間が約15分。止まっていた時間は入れていない。見積もり（安全と状態監視でそれぞれ 1〜2 時間、遠隔操作で 30 分〜1 時間）よりかなり短かった
- **設定と承認・地図・認証も層に分けた（2026-12-02。済み）。backend の全部のコンテキストが層に分かれた。** 人間の方針で、今の動きを固定するテストを先に書くのは後回しにし、構成をそろえることを優先した（今あるシナリオのテストを変えずに全部通した。設定と承認の申請・承認・取り下げ・反映、利用者の管理は、外から固定するテストがまだ無い）。domain と application の単体テストは主な分かれ道だけ足した
  - **かかった時間**：AI（1つのエージェント）で約25分（2026-12-02 の 15:24〜15:50。読み始め・domain・application・出口・入口・組み立て・単体テスト・文書・確かめ）。そのうちシナリオのテスト（1回 1〜2.5 分。最後に2回くり返す）を回して待つ時間が約7分。見積もり（それぞれ 30 分〜1 時間）より短かった
- そのあとの順番（案）：画面（frontend の model と ui）
- 文言をコードで返す・保存する形（11章・11.4）に移すのは、応答と DB の形が変わるので、層に分けるのとは別の PR にする

### 12.1 frontend と共有するもの・しないもの

今は同じルールが複数の場所にあり、しかも中身が食い違っている。

- **済み（SETTINGS-065）**：設定項目の一覧（ラベル・ランク・既定値・範囲）と値のチェックは、domain の `SETTING_ITEMS`・`checkSettingValue`・`checkBatteryOrder` を backend・画面・デモが使う。画面の `frontend/src/shared/store/data.ts` は、domain の表に画面だけが使うこと（単位・刻み・入力のしかた）を足して作る。断る文は、backend の `settings/wording.ts` と画面の `shared/store/settingValue.ts` に同じ文を置く（文は共有しない。下の方針）
- 承認の数のルールが `approvalsNeeded`（domain。backend が使う）と `needApprovals`（frontend）の両方にある
- **済み（SAFETY-020・FLEET-009）**：緊急停止の原因の分類は、domain の `RECOVERABLE_EMERGENCY_CODES`・`isRecoverableEmergencyCode`（自動で戻る原因 8 つ）を backend と画面（`VehicleDetail.tsx`・`store.ts`）が使う。一覧に無い原因は、解除の操作が要る側に倒す

方針：

- **frontend と共有するのは、検証と表示に使う純粋なルールだけ**（設定項目の一覧と値のチェック、承認の数、緊急停止の原因の分類）。状態や理由を人間の言葉にする表は共有しない（frontend だけに置く。11章）。値のチェックで今の設定値が必要なものは、今の値を引数で受け取る形にする
- 割り当てのように、サーバーにしかない状態（ラッチ、手動操縦中、ハートビートなど）を使うルールは、frontend と共有しない
- **デモ**（`frontend/src/shared/api/demo.ts`）は、domain を共有するだけでは本物と同じにはならない。デモは application 層やルーティング、車両の動きまで書き直しているため。今後は「backend の application 層＋メモリ上の偽の出口」で動かす形にし、車両の動きのシミュレーションは共有の対象外とする（ROS 側には `sim_robot.py`・`sim_world.py` がある）

### 12.2 共有パッケージを作るための準備

- **済み**：ルートの workspaces に `packages/*` を足し、`packages/domain`（`@ve-con/domain`）を作った。backend と frontend の `dependencies` に入れてある
- **済み**：backend は CommonJS（`module: Node16`、`rootDir: ./src`）、frontend は `moduleResolution: bundler` なので、domain は tsc で **ESM（`dist/esm`）と CommonJS（`dist/cjs`）の2通り**に出力し、`exports` の `import`・`require` で振り分ける。型の宣言は `dist/cjs` に出す。`npm install`・`npm ci` のときに `prepare` でビルドされる。backend を ESM に移す案は、起動・テスト・Prisma の設定まで変わるので採らなかった
- **済み**：domain の依存のチェックは `packages/domain/.dependency-cruiser.cjs`。ルートのルールに加えて、`src` の外（ライブラリ・Node の組み込みも含む）への依存を止める（`domain-package-depends-on-nothing`）
- domain の中の相対 import には `.js` を付ける（`import { x } from './task.js'`）。ESM の出力は拡張子をそのまま残すので、付けないと Node が直接読んだときに見つからない（Vite と Vitest は付けなくても読める）
- domain を直したら出力し直す。`npm run dev`（ルート）は domain の出力を見張って作り直す（`npm run dev -w @ve-con/domain`）。`npm run build` は `dist` を消してから作る
- domain は時計と乱数に触らない。`Date.now()`・引数なしの `new Date()`・`Math.random()` を ESLint で止める（テストの中は使ってよい）。`process`・`setTimeout` などは型（`types: []`）で止まる
- 二重に読まれることに注意：backend の本番（node・tsx）は `require` で CommonJS の出力を読むが、Vitest は `import` で ESM の出力を読むことがある。domain は状態を持たない純粋な関数・値だけにするので、二重に読まれても困らない
- ルートの `shared/`（`agvProtocol.ts`）は、contracts を作るときに `packages/contracts` へ移すか、spec/contracts から作り直す（10.3。車両側の担当との合意が要る）
- 状態の名前（VehicleStatus など）は今、Prisma の schema・`agvProtocol.ts`・`frontend/src/shared/store/data.ts`・ROS の `mission.py`（文字列）に別々に書かれている（backend の `shared/types/index.ts` は Prisma の enum を再 export しているだけ）。TypeScript の中は domain の型を正とし、Prisma の enum と一致することを型のテストで確かめる。ROS との一致は contracts で守る
- **済み**：frontend の使われていない設定（`tsconfig.app.json` の paths、`package.json` の `"backend": "*"`）と、ルートに残っていた古い `prisma/schema.prisma`・`prisma.config.ts` を消した

### 12.3 新しい構成で機能を足す・層に分けるときの書き方

どの層に何を置くか（11章の表を、VE-con の dispatch の例で）：

| 置くもの | 層 | 例 |
|---|---|---|
| 状態・状態遷移・判断（業務のルール）。理由はコードで返す | domain（`packages/domain/src/<コンテキスト>/`） | `decideCancel`、`vehicleBlocker`、`planAssignments` |
| 1つの操作の流れ：読む → domain を呼ぶ → 書く → 命令を送る → イベントを返す。トランザクションとロックの範囲 | application（`backend/src/<コンテキスト>/application/<操作>.ts`） | `cancelTask.ts`。`makeCancelTask(deps)` が `(input) => Promise<結果>` を返す形 |
| DB・MQTT・Socket.IO・時計・ほかのコンテキストの読み方 | 出口（`outbound/`） | `prismaDispatchRepositories.ts`、`mqttVehicleCommands.ts` |
| HTTP・Socket.IO で受ける命令・MQTT の受信・タイマー。受け取る → ユースケースを呼ぶ → イベントを publish → presenter で応答 | 入口（`inbound/`） | `cancelTaskHandler.ts`、`autoDispatchScheduler.ts` |
| 応答の形と文（今は `wording.ts` で文にする） | 入口の presenter（`inbound/presenters.ts`） | `presentCancelTask` |
| 組み立て | 起動（`main/<コンテキスト>.ts`） | `main/dispatch.ts` |

手順：

1. **ポートを足す**：application が外に頼みたいことを、`application/ports.ts` に interface で書く。名前と型は業務の言葉で（Prisma の型・トピック名・HTTP の形を出さない）。状態を書き換える口は「今の状態が from のときだけ」の形にし、書き換えたかを boolean で返す。トランザクションの中で使う口は `DispatchRepositories` に足し、外で読む口は `DispatchReader` などに足す。時計・開発者向けの記録・UnitOfWork は `shared/application/` のものを使う
2. **出口で実装する**：`outbound/` にポートの実装を書く。トランザクションの中のものは `tx`（`Prisma.TransactionClient`）を受け取って作る（`dispatchRepositories(tx)` の形）。ほかのコンテキストの service を読むのは出口だけ（`otherContexts.ts`）。ほかのコンテキストの口が要るとき（運行管理が設定の値・地点を読むなど）は、出口で import せずに `main/` から関数で渡す（`makeDispatchSettings`・`makeWaypoints`）
3. **ユースケースを書く**：`make<操作>(deps)` で、依存をポートだけで受け取る。ロックは決めた順番（dispatch は 車両 → タスク）で取り、ロックしたあとに読み直してから domain を呼ぶ。画面には直接知らせず、`DispatchEvent` を返す。文は作らない（コードと値で返す）
4. **入口を書く**：ハンドラーは判断を持たない。応答の形は presenter（純粋な関数）で作る。応答の形と文を変えないときは、前の文を `wording.ts` に移して使う
5. **組み立てる**：`main/<コンテキスト>.ts` で出口をポートに差し、`routes.ts`・`server.ts` から使う
6. **テスト**：domain は `packages/domain` に単体テスト（シナリオの ID を付ける）。application はポートの偽物（`fakes.testing.ts` の形。名前が `*.testing.ts` のファイルはビルドに入らない）で主な分かれ道を確かめる。外から見た動きはシナリオのテスト（16.1）が確かめるので、層に分けるときはシナリオのテストを変えずに全部通す
7. **確かめる**：`npm run lint`・`npm run build`・`npm test`・`npm run test:scenarios -w backend`・`npm run depcruise`・`node scripts/spec-check.mjs`。違反が消えたら `npm run depcruise:baseline -w backend` で一覧から外す（増やさない）。循環の既知の違反は、循環の道すじが変わると（間のファイルが消えるなど）同じ依存でも「新しい違反」と出る。そのときは依存が増えていないことを確かめてから一覧を作り直し、PR の説明に書く

決まった作り方：

- **どの行をロックするかが、読むまで分からないとき**（タスクの担当の車両など）：ロックせずに読む → 決めた順番（車両 → タスク）にロック → ロックしたあとに読み直して domain で決め直す → 読んだ前提（担当の車両）が違っていたら、何も書かずにトランザクションを終えてやり直す。やり直しは回数に上限を付け、超えたら例外（入口が 500）。例は `cancelTask.ts`・`updateTask.ts`。単体テストでは、偽物の UnitOfWork の `beforeTx`・`everyTx` で、読んだあとに担当を変えて確かめる
- **ロックしない書き込み**（車両からの進捗のように、DB に書く前にほかのことをしたいもの）は、「今の状態が X のときだけ」「終わっていないときだけ」のような条件付きの書き換えにし、書き換えなかったら何もしない
- **途中で外に知らせる必要がある操作**（進捗：DB に書く前に画面に知らせる）は、ユースケースを段階に分け（`taskProgress.ts` の `accept`・`record`）、入口が順に呼んで、あいだでイベントを publish する
- **コミットしたあとの車両の記録**（`recordVehicleLog.ts`）は、失敗してもユースケースを止めずにイベントを返す（書き込みと命令はもう済んでいるので、画面への知らせを落とさない）。失敗は開発者向けの記録に残す
- **応答・履歴・記録の文**：今の方針は「application と domain はコード（と値）で返し、文は `wording.ts`（履歴・記録・理由）と `inbound/presenters.ts`（応答）で作る」。**新しい機能も、初めから同じ形**（コードで返し、文は `wording.ts` に足す）にする。frontend で文にする形（11章・11.4）へ移すのは、応答と DB の形が変わるので、全部まとめて別の PR にする（そのとき `wording.ts` は消える）
- **イベントの足し方**：`events.ts` の `DispatchEvent` に、起きた事実の名前（`TaskCreated`・`TaskFinishedByVehicle` など。命令の名前にしない）で足す。ユースケースが返し、入口が publish する。購読者は `main/dispatch.ts` で組み立てる：画面への知らせは `outbound/socketDispatchNotifier.ts` の switch に足し（知らせないものも case に並べる。型で抜けが分かる）、自動割り当てのやり直しは `main/dispatch.ts` の `KICK` の表に足す
- **ほかのコンテキストから呼ばれる受け取り口**（MQTT の受信・Socket.IO で受ける命令など、`shared/` にあるもの）は、`shared` からコンテキストを import しない。コンテキストの入口に受け取り口を作り、`main/server.ts` で `shared` のものに登録する（例：`inbox.on('task', dispatch.taskProgressReceiver)`、`socketServer.onConnection(safety.socketHandlers)`）。MQTT の受け取り口は、入口が決めた渡し方で呼ばれる（多くは車両ごとに1列で、同じ車両の分は前の処理が終わってから。緊急停止・障害物の距離・経路は列に入れない。11.1）
- **画面への知らせの順番を保ちたいとき**（緊急停止：命令 → 手動操縦を止める → 記録、定期報告：写しの知らせ → 記録）は、ユースケースが publisher をポートとして受け取り、途中で publish する（安全・車両の状態監視・遠隔操作の `make…({ …, events })`）。publish は同じ流れの中ですぐに購読者を呼ぶ（`main/eventBus.ts`）。運行管理のように、終わってからまとめて返してよいものは返す形のまま
- **ほかのコンテキストに問い合わせる・頼むとき**（運行管理が「手動操縦中か」「ラッチがあるか」、遠隔操作が「立て直しを許すか」、状態監視が「原因を忘れて」）は、application にポートを書き、`main/<コンテキスト>.ts` で相手の口（`safety.latch` など）を関数で渡す。`main/` どうしは循環させない（安全 ← 状態監視・遠隔操作 ← 運行管理 の向き）。起きた事実を知らせるだけなら、イベントにする
- **車両の記録**は、どのコンテキストも `shared/application/vehicleLog.ts` の書き手を使う（各コンテキストの出口が文にして渡す。`main/shared.ts` で1つ作る）。画面への新着の知らせ（log:new）は、書いたあとにイベント（`VehicleLogWritten`）で送るか、`recordVehicleLog`（書いてすぐ知らせる）で送る

## 13. 車両側（Python・C++）

- **ROS 2（Python）**：「ROS に依存しない中心部」と「ROS のノード」が、ある程度分かれている。この形を正式なルールにする
  - **中心部の条件**：ROS・ファイル・時計・カメラやセンサーに直接触らない
  - 対象：`mission.py`、`safety.py`、`robot_core.py`、`drive_model.py`、`protocol.py`、`waypoints.py`、`aruco_core.py`、`marker_correction.py`（マーカーで自己位置を補正するかの判断。VCTRL-100〜109。ROS のノード `marker_localizer.py` から 2026-12-04 に切り出した。時刻は `now` で受け取る）、`sim_world.py`
  - 今は中心部にも、ファイルの読み込み（`waypoints.py`、`aruco_core.py`、`sim_world.py`）や `time.time()`（`mission.py`、`sim_world.py`）がある。`mission.py` はすでに `now` を引数で受け取れる形になっているので、呼ぶ側から必ず渡すようにする。ファイルの読み込みはノード側に移す
  - パッケージをまたぐ依存（`agv_main.ros_utils`）があり、テストは `sys.path` を書き換えて読み込んでいる。作り直しのときに整理する
  - 変異テストは mutmut。ただし画像処理（`aruco_core.py`）は、変えても結果が変わらない変異が多く出るので、変異テストの対象から外し、決まった画像を使った例のテストで確かめる
  - `sim_world.py`（シミュレーター）も変異テストの対象から外す。実機の代わりに動く試験用の部品で、車両の判断や安全には効かない。乱数・スレッド・時計を使うので、変異の判定も安定しない
  - mutmut の対象とテストは、パッケージごとの `setup.cfg` の `[mutmut]` に書く（`agv_main`：`safety.py`・`robot_core.py`・`drive_model.py`・`protocol.py`、`agv_navigation`：`mission.py`・`waypoints.py`、`agv_vision`：`marker_correction.py`）。`agv_navigation` は `agv_main` を読むので、`PYTHONPATH="$PWD/../agv_main" mutmut run` で回す
- **ESP32（C++）**：`test_host/` でパソコン上のテストができている。実機に依存しない部分を増やす。変異テストは準備が重いので後回しにするが、**ESP32 は安全の最後の層（緊急停止、watchdog）なので、その代わりに `@安全` のシナリオをすべてテスト（または `@実機` の記録）で確かめることを必須にする**
- **安全の上限**（案。まだ決めていない）：手動操縦の速さの上限は、今 backend（`packages/domain/src/remote-operation/manualDrive.ts`）と ROS（`mission.yaml`）の両方にあり、値は一致している（0.3 m/s、1.0 rad/s）。車両側を正とし、backend の値は使い勝手のための重ねがけと位置づける案
- 層の分け方を無理に TypeScript とそろえる必要はない。そろえるのは **仕様の書き方（`.feature`・状態遷移表・ID）** の方

## 14. 道具

| 目的 | TypeScript | Python（ROS 2） | C++（ESP32） |
|---|---|---|---|
| テスト | Vitest（backend・frontend・scripts・packages） | pytest（今のまま） | 今の `test_host`（今のまま） |
| 変異テスト | StrykerJS（vitest-runner） | mutmut（ROS に依存しない中心部だけ。Linux で実行） | 後回し。候補は Mull（clang++ でのビルドが必要） |
| プロパティベーステスト | fast-check（`@fast-check/vitest`） | Hypothesis（6.168.x 以下に固定） | ― |
| 画面 | Testing Library、Playwright（スクリーンショットの比較も Playwright の機能を使う） | ― | ― |
| 層のチェック | dependency-cruiser（ワークスペースごとに実行） | ― | ― |
| 仕様とテストの対応 | Node のスクリプト1本（`@cucumber/gherkin` で `.feature` を読み、各言語のテスト名の ID と突き合わせる） | 同じスクリプト | 同じスクリプト（後回し） |

補足（2026-11-30 に公式の情報で確認）:

- **Vitest にした理由**：StrykerJS には `node:test` 専用のランナーがない（追加の PR は未マージ）。Tap Runner で動かすことはできるが、カバレッジがテストファイル単位で遅い。Command Runner ではカバレッジ分析が効かない。Vitest ならテスト単位のカバレッジ分析が使える
- **Vitest と StrykerJS は、バージョンを固定する。** Vitest 4・5 との組み合わせで、変異の判定を誤る問題が残っている（StrykerJS の issue #6073・#6213・#6192 など）。Windows でも問題が報告されている（#6329・#6295）。今は Vitest 4.1.12・StrykerJS 10.1.1 に固定している（設定は2つ。domain は `packages/domain/stryker.config.mjs`（`npm run test:mutation -w @ve-con/domain`。割り当ての決め方 `assignment.ts` と `task.ts`・`vehicle.ts`・`lifecycle.ts`。今は知らせるだけで、下限は点数を見てから決める）、application は `backend/stryker.config.mjs`（`dispatch/application/` のユースケースを、ポートを偽物に差し替えた単体テストで調べる。知らせるだけ）。StrykerJS は backend の devDependencies に入れたものを、domain もルートの node_modules から使う。対象のファイルは、シナリオが `@done` になった部分から、層に分けたところを広げる。シナリオのテスト（16.1）は、変異ごとに backend と本物の DB・ブローカーで回すのは重いので、変異テストには使わない）。Vitest のメジャー版を上げるのは、StrykerJS の対応を確かめてからにする。Vitest の `isolate` は既定（true）のまま使い、ブラウザーモードは使わない。変異テストは CI（Linux）で回す
- **Python のバージョン**：車両側の Docker は ROS 2 Humble（Python 3.10）。手元では 3.13 で動かしている人がいるので、テストは Python 3.10 のコンテナで回す。最新の Hypothesis（6.170 以降）は Python 3.11 以上が必要なので、6.168.x 以下に固定する
- **mutmut**：3.9.0 から Windows でも動くが、遅く、出たばかりなので、Docker か WSL（Linux）で動かす。`setup.cfg` の `[mutmut]` で、対象を中心部のファイルに絞る（13章）。版は 3.9.0 に固定している（`ci/requirements-mutation.txt`。pytest などは `ci/requirements-ros-test.txt` と同じ版）。2026-12-02 に Python 3.10 のコンテナで全部を回して、約2分（変異は約2,900）
- **開発用のコンテナ**：`.devcontainer/`（Node 24、Python 3.10 と pytest・mutmut）。Docker は docker-outside-of-docker（手元の Docker を使う。docker-in-docker より軽く、特権のコンテナがいらない）。Testcontainers が立てたコンテナには `host.docker.internal` でつなぐ。PostgreSQL と Mosquitto は、今までどおり手元で `docker compose up -d postgres mosquitto` で立て、コンテナからは `host.docker.internal` でつなぐ。ROS 2 の開発コンテナ（`docker-compose.yml` の `ros2_dev`）とは別物で、`docker-compose.yml` は使わない。`node_modules` は Docker のボリュームに置き、手元（Windows）のものと混ぜない
- **Mull**：Clang/LLVM のプラグインなので、今の `test_host/run.sh`（g++）のままでは使えない。Linux で clang++ に替えれば使える見込み（未検証）
- **変異テストの範囲**：StrykerJS の incremental モード（前回の結果のファイルと比べ、変わったところだけを調べ直す）を使う。結果のファイルは CI で引き継ぎ、月に1回は全部を調べ直す
- **CI の既製の仕組み**：PR の題名のチェックは既製の Action、ライブラリの更新は Dependabot を使う（15章）。どれも版を固定する
- **dependency-cruiser**：`paths` を書いてある tsconfig（frontend は `tsconfig.app.json`）を指定し、ワークスペースごとに実行する
- **開発環境**：Linux が前提の道具（mutmut、スクリーンショット、Python 3.10 の pytest）は、CI と Docker で動かす。手元の Windows で動かすことは必須にしない。手元でも動かしたい人のために、開発用のコンテナ（devcontainer。`.devcontainer/`）を用意した
- **Gherkin**：英語のキーワードで中身が日本語の書き方は、Gherkin の標準の書き方で、`@cucumber/gherkin` でそのまま読める

## 付記1. 用語集とデータ辞書の使い方（README の 8.1）

- domain のコードでは、用語集の英語名だけを使う。DB の列名をそのまま使わない
- データ辞書の各項目には、対応するドメインの言葉を書く。対応がない項目（作成日時など）は「なし」と書く
- データ辞書は、できるだけ Prisma のスキーマのコメントや `spec/contracts/` から自動で作る。手で書くと実装とずれるため
- 例：ドメインの「空いている車両」の英語名は `isAvailable`（案）。今のコードでは domain の `dispatch/assignment.ts` の `vehicleBlocker()` が null を返す車両にあたる。「割り当てない残量」は、コードでは `battMin`、DB の設定では `ops.batt_min`（%）

## 付記2. スクリーンショットの撮り方（README の 7章）

- Docker の中の決まったブラウザで撮る（Windows の手元では撮らない）
- 日時・地図・車両のデータは固定したものを使い、アニメーションは止める
- 撮る画面は、監視（`Monitor`）、タスク（`Tasks`）、車両の詳細（`VehicleDetail`）、地図（`MapPage`）から始める

## 15. CI と GitHub の設定

できるだけ既製の仕組みを使い（README の 2章）、自作するのは「仕様とテストの対応を確かめるスクリプト」1本だけにする。

- main は GitHub のルールセットで守る。直接の push を禁止し、PR を必須にする。マージの前に、下の「PR ごとに回すチェック」が通ることを求める。GitHub の承認やコード所有者の承認は必須にしない
- CI が通らない PR はマージしない。マージの確認は口頭でよい（README の 10章）

**PR ごとに回すチェック**（1つでも通らなければマージできない）

1. ビルド・型・書き方のチェック
2. テスト（TypeScript、Python 3.10 のコンテナでの pytest、`test_host`）。backend のシナリオのテスト（`npm run test:scenarios -w backend`。16.1。行ロックや、同時に起きた操作もここで確かめる）は、Testcontainers で本物の PostgreSQL と Mosquitto を立てて回す（「DB を使うテスト」のジョブ。1分ほどで終わるので PR ごとに回す）
3. 仕様とテストの対応（自作のスクリプト）
   - `@done`・`@バグ` のシナリオの ID が、テストの名前にあるか。ただし `@実機` は確認の記録、再現が安定しない `@バグ` は Issue へのリンクで代えてよい（`@ready` は、テストがなくても落とさない）
   - テストが、存在しない ID を使っていないか
   - 状態遷移表のファイルの [ID] に、シナリオがあるか。逆に、状態遷移表を指す Feature のシナリオの ID が表（「## 表」の節）に出てくるか（逆の向きは警告だけ。表に書けないシナリオは、表のファイルの「表に書けないこと」に [ID] を書けば警告しない。別の表に出てくるときは、その表を教える）
   - 状態のタグが1つだけ付いているか。`# 問い:` が残ったシナリオが `@ready`・`@done` になっていないか
   - どのシナリオにも `Given`・`When`・`Then` がそろっているか（タグに関係なく。README 6章）
   - `Feature:` の下に「目的:」「範囲外:」「状態遷移表:」の行が1つずつあり、中身が空でないか。「状態遷移表:」は表のパス（`spec/…/states/….md`。1行に並べて書く）か「なし」。`.feature` に `Feature` が無いのも落とす
   - `？？？` が残る状態遷移表を指す Feature に、`@ready`・`@done` のシナリオがあるか（どのマスがその機能に関わるかを機械で決められないので、警告だけ。表ごとに1件）
   - シナリオの値が、テストに出てくるか（最初は警告だけ）
4. 依存の向き（dependency-cruiser。11.2）
5. PR の題名が Conventional Commits の形か（既製の Action）
6. 画面を変えた PR では、スクリーンショットの差分（Playwright の比較機能）。差分が出たら、AI が直すか、基準の画像を変える仕様の PR にする

**夜間に回すチェック**（時間がかかるもの。マージは止めない）

7. 変異テスト（StrykerJS と mutmut。`.github/workflows/mutation.yml`）。最初は結果を知らせるだけで、数字を見てから AI が止める下限を決める。StrykerJS は domain（`packages/domain`）と backend の application を別々に回す（14章）。ファイルごとの点数を Actions の Summary に出し、結果を artifact に30日残す。mutmut は Python 3.10 のコンテナで、毎回全部を回す
8. MQTT を立てて回すテスト、約束（contracts）のテスト

依存しているライブラリの更新は、Dependabot が PR を出す。題名の頭には `chore(deps)` を付ける設定にする（題名のチェックを通すため）。

## 16. テストの書き方

- テストの名前（またはそのすぐ上のコメント）に、シナリオの ID を入れる（例：`test('DISPATCH-001 一番近い車両を選ぶ', …)`、Python は `# DISPATCH-001`）。`scripts/spec-check.mjs`（`npm run spec:check`）が、テストのファイルの中の ID を探して突き合わせる
- `@実機` のシナリオは、テストの代わりに `# 記録: 日付と結果（または記録の場所）` のコメントをシナリオの中に書く。再現が安定しない `@バグ` は `# Issue: <URL>` を書く

- テストは、できれば実装とは別のセッションで書く。テストが実装に引きずられるのを減らすため（強制はしない）
- シナリオに書いた値（10m、車両B など）は、シナリオと同じ単位の名前付きの定数で書く（例：`const distanceM = 10`）
- 作り直す前に、確定したシナリオを、作り直しても形が変わらないところ（外から呼ばれる窓口や、車両・画面とのメッセージ）を通してテストする。中の部品に直接つながったテストは書かない

### 16.1 シナリオのテスト（backend）

- **外の窓口だけを通す。** 画面の代わりに HTTP の API を呼び（画面からの命令と画面への知らせは Socket.IO）、車両の代わりに MQTT のメッセージを送り、結果は API の応答・車両に届いた命令・画面への知らせ・DB で確かめる。中の部品（`mqttInbox`・application のユースケースなど）を `vi.mock` しない。差し替えてよいのは時計くらい（下）
- **今の範囲**：`spec/dispatch/` の `@done` のシナリオは、DISPATCH-020（時間が条件。下の「時計」）を除いて全部ここにある（`backend/test/scenarios/dispatch/`）。前のテスト（`taskController.*.test.ts`・`dispatchService.test.ts`・`taskProgressService.test.ts` と、本物の DB を使う `*.db.test.ts`・`npm run test:db`）は、ここに移して消した。`spec/fleet-monitoring/` の @未確認 のシナリオ（5秒の境目は domain の単体テスト。@ready のシナリオの ID は付けない。今の動きが仕様と違うことがあるため）と、シナリオの無い安全・状態監視・遠隔操作の今の動き（名前は「（今の動き）〜」）も、層に分ける前にここに書いた（`fleet-monitoring/`・`safety/`・`remote-operation/`・`settings/`）。`spec/fleet-monitoring/vehicle-management.feature` の @done のシナリオは `fleet-monitoring/vehicle-management.test.ts` にある（FLEET-068 だけは、今の動きのテストに ID を付けた `fleet-monitoring/vehicles-api.test.ts`。端末の側で出す文だけは frontend の単体テスト。FLEET-064 の「〜を保存しました」は `frontend/src/shared/store/vehicleSave.test.ts`、FLEET-068 の「【テスト】〜をオンラインにしました」は `frontend/src/shared/store/testOnline.test.ts`）。時間を待つもの（手動操縦の 0.6 秒・3分のタイムアウト）は、application の単体テスト（偽の時計。`remote-operation/application/remoteOperation.test.ts`）で確かめる
- **本物の DB とブローカー。** `backend/test/support/globalSetup.ts` が、Testcontainers で使い捨ての PostgreSQL（postgres:15-alpine）と Mosquitto（eclipse-mosquitto:2）を立て、`prisma migrate deploy` を流す。接続先は `setupEnv.ts` が環境変数に入れる。開発用の DB には触れない。backend は dotenv で `backend/.env` も読むが、`backend/.env.example` にある値は全部 `setupEnv.ts` が決めて入れる（dotenv は、すでにある値を上書きしない）ので、手元の `.env` の値はテストに混ざらない。値を足したら、両方に足す。地点は本物のファイル（`edge_ai/ros2_ws/src/agv_navigation/config/waypoints/<地図名>.yaml`）を読む（`setupEnv.ts` の `WAYPOINTS_DIR`）。テスト用の地点のファイルは置かない。シナリオの座標（Dock-A (-3, -0.8)・Dock-B (0, -4)・Station-1 (2.25, 1) など）は、本物の demo_map の地点に合わせて書く
- **置き場所**：`backend/test/scenarios/<コンテキスト>/<feature の名前>.test.ts`（例：`dispatch/cancel-task.test.ts`）。テストの名前にシナリオの ID を入れる。Scenario Outline は `test.each` で例の行ごとに回す。仕様のシナリオに無い不変の性質（ロックの順番でデッドロックしない など）は、別のファイル（例：`dispatch/lock-order.test.ts`）に、ID を付けずに「（不変）…」の名前で置く
- **道具**（`backend/test/support`。`index.ts` からまとめて読み込む）
  - `setupScenario()`：ファイルの先頭で1回呼ぶ。本物の backend（`src/main/server.ts`。本番の `app.ts` と同じ組み立て）を空いているポートで立てる。テストごとに DB を空にする。backend がメモリに持つ状態（11.1 の表）は、同じファイルの中では残る
  - `world.api.loginAs('OPERATOR')`：その役割の利用者を DB に作り、本物のログインでトークンをもらう。`.get`・`.post`・`.put`・`.patch`・`.delete` は `{ status, body }` を返す。同じ利用者で2回ログインすると、前のトークンは使えなくなる（後からのログインで前を無効にする決まりのため）。同じ役割の人が2人要るシナリオは、名前を変える（`loginAs('OPERATOR', 'オペ花子')`）
  - `world.vehicles`：車両の代わり。`telemetry`・`taskProgress`・`emergency`・`publish` で `agv/{id}/…` に送る。backend が送った `agv/{id}/command` を捕まえ、`waitForCommand(id, 条件)` で待つ
  - `eventually(() => expect(…))`：条件がそろうまで待つ（backend が MQTT のメッセージを処理し終わるのを待つときなど）。決まった時間だけ眠る書き方はしない
  - `world.openScreen(client)`：画面の代わり（`screen.ts`）。その利用者のトークンで Socket.IO につなぐ。`emit('manual_emergency_stop', { vehicleId })` のように画面からの命令を送って返事を受け取り、backend が画面へ送る知らせ（`task:progress` など）を `eventsNamed`・`waitForEvent` で見る。テストが終わると切る
  - `world.flushCommands(operator)`：「車両に何も送られない」を確かめるための印（`flush.ts`）。backend がここまでに送った命令が全部 `world.vehicles` に届くまで待つ（印の車両とタスク。ID は `flush` で始まる）。そのあとで `commandsFor` を見る
  - `world.devLog.records()`：backend が書いた開発者向けの記録（`devLog.ts`。11.5）。このテストが始まってからの分を、1行 JSON の形（`event`・`level`・`vehicleId` など）で返す。backend を立てる前に使い捨てのフォルダへ記録のファイルを書き始めさせ（本番は `backend/logs`）、そのファイルを読む。「記録に `TASK_PROGRESS_IGNORED` が残る」を確かめるときに使う
  - `givenVehicle`・`givenTask`・`givenSetting`・`testDb()`：前提のデータを作る・DB を確かめる。`givenVehicle` は最後の telemetry を今にし（しないと、オフライン検知が5秒で OFFLINE にする）、今いる地図を demo_map にする。「最後の定期報告から 3001 ミリ秒」のような条件は、時間を待たずに `lastHeartbeat` で作る
  - `lockRow(table, id)`・`holdLock(take)`・`waitForLockWaiters(pattern, count)`・`waitForStatementsDone(pattern)`：同時に起きる操作の順番を起こす（`locks.ts`。下の「同時に起きる場合」）。ロックを持ったまま落ちたテストの分は、`setupScenario` がテストごとに放す
- **書き方**：自動割り当ては、API でタスクを作るとその場で走る。「自動割り当てが走る」は「今すぐ割り当て」（`POST /api/dispatch/auto/run`。走っている分が終わってから1回走り、終わってから応答する）で起こす。待ちの理由はタスク一覧（`GET /api/tasks` の `autoDispatchNote`）で見る。DB に書き込めないこと（DISPATCH-026）は、テスト用の DB にトリガーを置いて起こす
- **同時に起きる場合は、DB の行のロックで backend を止めて順番を起こす。** 2つの操作を始める時間のずれには頼らない（手元と CI で狙った順番が起きたり起きなかったりするため）。テストが別の接続でトランザクションを始めて、backend が次に触る行を `SELECT … FOR UPDATE` でロックし（`lockRow`）、操作を始め、backend がそのロックで待たされたことを `pg_stat_activity`（`wait_event_type = 'Lock'` で、実行中の文が形に合うもの）で確かめてから（`waitForLockWaiters`）、ロックの中で前提を書き換えてコミットする（`lock.commit(tx => …)`）。どの行をどの順でロックするかは backend/src を読んで確かめ、`test/scenarios/dispatch/races.ts` の先頭に書く。例：
  - 割り当てる直前（DISPATCH-022・023・051）：車両の行をロック → 割り当てを始める（backend は割り当て先を選んだあと、車両のロックで待つ）→ ロックの中で車両を異常停止中にする・別のタスクを持たせる → 放すと backend は最新の状態で確かめ直して断る
  - 書き込む前に取り消す（DISPATCH-024・037）：車両の行をロックして自動割り当てを止め、その間に取り消し（割り当て待ちのタスクなので、タスクの行だけをロックする。担当の車両があるときは 車両 → タスク の順にロックする。11.1）を通してから放す
  - ロックを使わない処理（車両からの進捗の条件付きの書き込み。DISPATCH-045）：書き込み（UPDATE）も行ロックを取るので、テストが先にその行をロックすれば止められる。同じ行を待つものは、PostgreSQL が待ち始めた順に通すので、先に待たせた操作が先に書き込む
  - 一意の制約（DISPATCH-125）：再発行の INSERT は、外部キーの確かめで元のタスクの行を読むので、元のタスクをロックすると INSERT の途中で止まる。その間に2人目が再発行すると、一意の索引で1人目を待つ
  - 順番が応答を待つだけで決まるもの（DISPATCH-038：書き込みが終わってから取り消す）は、ロックを使わない
  - くり返しは要らない。シナリオの順番（両方の順番があるものは両方）を1回ずつ起こす
- **テストどうしを干渉させない**：backend は同じファイルの中で立ったままなので、前のテストが起こした非同期の処理（取り消しのあとの自動割り当て、オフライン検知など）が、次のテストの前提を空にしたあとに届くことがある。そのため車両とタスクの ID はテストごとに変える（例：`A031-ASSIGNED`。前のテストの遅れて届いた命令を、`waitForCommand` が拾わないように。緊急停止のラッチなど、backend がメモリに車両ごとに持つ状態も持ち越さないように）。自動割り当ての定期の見回りは、テストの中では走らない（`setupEnv.ts` で1時間にしている）。「見回りを待たずに自動割り当てが走る」は、そのおかげで見分けられる
- **型**：`backend/test` の型は `npm run lint -w backend` の中で確かめる（`backend/test/tsconfig.json`。src のテストも含む）
- **時計**：今のコードは `Date.now()`・`new Date()`・`setInterval` を直接使っている（オフライン検知の5秒、自動割り当ての3秒ごとの見回り、手動操縦のタイムアウト、緊急停止の記録をさかのぼる時間）。シナリオのテストは本物の時計のまま、時間に頼らない形（すぐに確かめられること）から書く。時間が条件のシナリオ（5秒届かなければオフライン など）は、`vi.useFakeTimers` を使わずに、層に分けるときに application へ**時計のポート**を入れてから書く（2026-12-02 に決めた）。偽の時計は Prisma・MQTT の内部のタイマーまで止めてしまい、本物の DB とブローカーを使うテストと相性が悪いため。時計のポート（`shared/application/clock.ts`）は、層に分けた自動割り当てと取り消しに入った。ただし見回りのタイマー（`setInterval`）は入口にあり、backend を外から動かすテストで時間を進める口はまだ無いので、DISPATCH-020（3秒ごとの見回り）は `src/dispatch/inbound/autoDispatchScheduler.test.ts`（ユースケースを偽物にし、偽のタイマーで回す単体テスト）で確かめている。境目ちょうどの値（定期報告から 3000 ミリ秒・予定日時ちょうど）は、本物の時計では決める時点で少し過ぎるので、シナリオのテストではその分を差し引いて作り、ちょうどの境目は割り当ての決め方の単体テスト（`packages/domain/src/dispatch/assignment.scenarios.test.ts`）で確かめる
- **手元での動かし方**：Docker Desktop を起動して `npm run test:scenarios -w backend`。コンテナを立てるのに5〜10秒かかる（初回はイメージの取得も）。2026-12 に Windows＋Docker Desktop で測ると、Testcontainers の DB への `SELECT 1` は1回 0.6ms（20回の平均）で、Docker の中で回す必要はなかった。同じ PC で `-p 5433:5432` のように小さい番号のポートに出した DB は1回 0.1〜0.3 秒かかった（Testcontainers が使う 32768 以降の番号のポートなら速い。原因は未確認）
- CI では「DB を使うテスト」のジョブで、`test:scenarios` を回す（GitHub Actions の ubuntu には Docker がある）。本物の DB を使う単体テスト（`*.db.test.ts`・`npm run test:db`）は、行ロックや同時に起きた操作もシナリオのテストで外から確かめられるようになったので無くした
- **速さの目安**：シナリオのテストは1本あたり平均0.5秒ほど（2026-12 に74本で、手元30〜40秒・CI のジョブ全体で約1分）。今はファイルを1つずつ順に回している。シナリオのテスト全体が3分を超えたら、ファイルごとに別の DB とブローカーを用意して並列に回す（道具は DB とブローカーの接続先を差し込む形なので、globalSetup で worker ごとに DB を作れば足りる）か、CI でテストを分けて同時に回す。細かい分かれ道は domain・application の単体テスト（1本数ミリ秒）で確かめ、シナリオのテストはシナリオ1つにつき数本に保つ
- 画面の部品は、jsdom の上で Testing Library を使い、利用者に見えるもの（役割・文字）で探して確かめる（見本：`frontend/src/shared/ui/Card.test.tsx`）

## 17. 生き残った変異の扱い

変異テストが確かめるのは「テストがコードを縛っているか」であり、「テストが仕様を正しく表しているか」ではない。変異テストは見張り役ではなく、怪しい場所を知らせる道具として使う。下限を入れて厳しくするのは domain だけの予定（今は domain もまだ知らせるだけ。`packages/domain/stryker.config.mjs` の `break: null`。下限は点数を見てから決め、入れるかは人間に聞く）。application は結果を知らせるだけにする（対象は層に分けたユースケース。今は運行管理・安全・車両の状態監視・遠隔操作の全部。14章）。

| 生き残った変異 | 意味 | すること |
|---|---|---|
| 対応するシナリオがあり、テストが弱いだけ | テストの抜け | テストを足す。足すテストには、そのシナリオの ID と値を使う |
| どのシナリオにも書かれていない動きを壊した | 仕様にないルールを書いたか、仕様に抜けがある | テストを足さずに、人間に確認する（仕様の問題） |
| 防御的なコード（入力の形の確認、空の値の確認）を壊した | ドメインのルールではない | 消さない。防御的なコードだとコメントに書く |
| 壊しても動きが変わらない（等価な変異） | 問題なし | `docs/mutation-exclusions.md` に理由を書いて除外する |

- 数値（しきい値・時間・回数）を含む分岐は、ドメインのルールとして扱う。ハートビートの5秒や、手動操縦のタイムアウトなどには、シナリオが必要である
- 数値は domain のコードに直接書かず、設定から受け取るか、名前付きの定数を集めたファイルに置き、シナリオ ID を添える
- 生き残った変異の中には、道具の誤判定が混ざることがある。人間に確認する前に、その変異を手で当てて、テストが本当に通るかを確かめる

## 18. 土台として入れたもの

**1a：2週間で入れる**

- CI（ビルド・型・テスト）と、main のルールセット
- PR の題名のチェック、PR テンプレート、Commit Commands の導入
- `spec/` のひな形と `spec/README.md`、その先頭の要約
- skill `spec`（Anthropic の skill-creator で作る）
- 仕様とテストの対応を確かめるスクリプト（ID の有無だけ）
- 依存のチェック（今あるルール違反を一覧にして、新しい違反だけを止める）
- テストのための準備（テスト用の DB と MQTT を立てる。テストで時刻を決められるようにする）
- Dependabot

終わったとみなす条件：上のものが main に入り、CI が通っていること。

**1b：必要になったときに入れる**

変異テスト、シナリオの値とテストの値の突き合わせ、プロパティベーステスト、約束（contracts）のテスト、画面のテストとスクリーンショット、E2E、C++ の仕様とテストの対応。
