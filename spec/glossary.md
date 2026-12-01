# 用語集

ドメイン（業務）の言葉と、その意味、コードで使う英語名をまとめる。決めるのは人間で、AI が案を書く（README の 9.1）。
DB の列や MQTT の項目との対応は、ここではなく `docs/data-dictionary.md`（AI が管理する）に書く。

- シナリオで使う言葉は、ここに載っているものを使う。載っていない言葉を使ったときは、AI が仕様の PR の「AI が補ったこと」に挙げる
- 「空いている」のように条件を持つ言葉は、条件まで書く（README の 7章。テストでそのまま組み立てられるように）

| 言葉 | 意味（条件まで書く） | コードの英語名 | 関係するコンテキスト |
|---|---|---|---|

## 段階2の案（車両の状態。AI が今のコードから書き出した。人間がまだ確かめていない）

シナリオでは、車両の状態をこの言葉で書く（DB の値は書かない）。移り方は spec/fleet-monitoring/states/vehicle.md。

| 言葉 | 意味（条件まで書く） | コードの英語名 | 関係するコンテキスト |
|---|---|---|---|
| 待機中 | 車両の状態が `IDLE` であること | `VehicleStatus.IDLE` | fleet-monitoring |
| 走行中 | 車両の状態が `RUNNING` であること。タスクを割り当てたとき、または車両が知らせてきたときになる | `VehicleStatus.RUNNING` | fleet-monitoring |
| 充電中 | 車両の状態が `CHARGING` であること（車両が知らせてくる） | `VehicleStatus.CHARGING` | fleet-monitoring |
| 異常中 | 車両の状態が `ERROR` であること。車両から緊急停止か ERROR が届いたときになる | `VehicleStatus.ERROR` | fleet-monitoring・safety |
| オフライン | 車両の状態が `OFFLINE` であること。telemetry が 5000 ミリ秒届かない、PC1 との接続が切れた、または登録したばかりでまだ通信していない | `VehicleStatus.OFFLINE` | fleet-monitoring |
| 未登録 | DB に車両の行が無いこと | ― | fleet-monitoring |
| telemetry | 車両が一定の間隔（PC1 は 1 秒に 2 回、ラズパイは 1 回）で送ってくる、状態・電池・位置などの知らせ。backend は最後に届いた時刻を覚え、オフラインの判定（5000 ミリ秒）と自動割り当て（3000 ミリ秒）に使う | `agv/{id}/telemetry`・`lastHeartbeat`（最後に届いた時刻） | fleet-monitoring・dispatch |
| 解除待ちの緊急停止 | 解除の操作をするまで続く緊急停止（ラッチ）を、backend が覚えていること。Web から緊急停止を押した直後（車両から異常が返る前）も含む | `emergencyState.hasLatched` | safety・dispatch |
| 手動操縦中 | だれかがその車両の手動操縦を始めてから、やめるまで | `manualDriveService.isDriving` | remote-operation・dispatch |
| 地点へ移動などの途中 | タスクではない移動（地点へ移動・ホームへ戻る）のやりかけがあると、PC1 が知らせていること | `mqttService.hasPendingMove` | fleet-monitoring・dispatch |

## 段階2の案（運行管理。AI が今のコードから書き出した。人間がまだ確かめていない）

| 言葉 | 意味（条件まで書く） | コードの英語名 | 関係するコンテキスト |
|---|---|---|---|
| 割り当て待ち | タスクの状態が PENDING であること | `TaskStatus.PENDING` | dispatch |
| 車両に渡したタスク | タスクの状態が ASSIGNED か IN_PROGRESS であること（「割り当て済み・実行中」）。1台の車両が持てるのは1つまで | `ASSIGNED`・`IN_PROGRESS` | dispatch |
| 終わったタスク | タスクの状態が COMPLETED・FAILED・CANCELLED のどれかであること | `FINISHED` | dispatch |
| 取り消し | 割り当て待ちのタスクを CANCELLED にすること。車両には何も送らない | `deleteTask` | dispatch |
| 中止 | 車両に渡したタスクを CANCELLED にし、車両に CANCEL_TASK を送ること | `deleteTask`（`CANCEL_TASK`） | dispatch |
| 担当車両 | タスクが割り当てられている車両 | `assignedVehicleId` | dispatch |
| 自動割り当ての対象 | 自動割り当てが拾ってよいタスク。作るときの初期値は「対象」 | `autoAssign` | dispatch |
| 空いている車両 | 自動割り当てで選んでよい車両。次のどれにも当てはまらないこと：オフライン、異常中、解除待ちの緊急停止がある、車両に渡したタスクを持っている、手動操縦中、電池が「割り当てない電池残量」未満、最後の telemetry から 3000 ミリ秒より長い、走行中、地点へ移動などの途中、充電中で電池が「バッテリー警告」未満、別の地図にいる（地図が不明なら今の地図にいるとみなす） | `vehicleBlocker`（`auto` あり） | dispatch |
| 割り当てられない車両（手動） | 手動の割り当てで断る車両。オフライン、異常中、解除待ちの緊急停止がある、車両に渡したタスクを持っている、手動操縦中、電池が「割り当てない電池残量」未満 | `vehicleBlocker`（`auto` なし） | dispatch |
| 待ちの理由 | 自動割り当てが割り当てなかったタスクに付ける、画面に出す理由 | `autoDispatchNote` | dispatch |
| 見回り | 自動割り当てが一定の間隔（3秒）で、割り当て待ちのタスクを調べ直すこと | `INTERVAL_MS` | dispatch |
| 割り当てない電池残量 | これ未満の電池残量の車両には割り当てない（設定。初期値 20%） | `battMin` | dispatch・settings |
| バッテリー警告 | これ未満なら警告を出す。充電中の車両は、これ以上たまっていれば自動割り当てに使う（設定。初期値 30%） | `battWarn` | dispatch・settings |
| 使用する地図 | 全車両が使っている地図（設定「使用する地図の切り替え」）。地点名はこの地図で引く | `activeMapId` | dispatch・map |
