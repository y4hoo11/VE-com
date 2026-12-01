# 車両の状態遷移表

段階2（spec/README.md の 18章）で、今のコード（2026-11-30 の main）から AI が書き出したもの。**まだ人間が仕分けていない。**
状態と出来事の名前（骨組み）も AI の案で、仕様の PR で直してよい。

- backend が持つ車両の状態は、**車両が知らせてきた事実の写し**（spec/README.md の 10章）。ただし、タスクの割り当て・取り消しや緊急状態の解除のように、backend が自分で書き換える出来事もある
- 状態の名前は用語集（spec/glossary.md）の言葉。コードでの名前との対応も用語集にある
- マスの書き方は spec/README.md の 6章。`[ID]` はシナリオ（`spec/fleet-monitoring/*.feature`、`spec/dispatch/*.feature`）
- 【仮】のテスト用の「手動でオンライン・オフラインにする」（`POST /api/vehicles/:id/test-online`）は、実機の確認のあとで消すので、表に入れていない

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 車両が状態を知らせる（異常停止中以外） | `agv/{id}/telemetry` に `status`（待機中・作業中・充電場所で待機・通信断）が入って届く | `mqttService.ts` |
| 車両が異常停止中を知らせる | `agv/{id}/telemetry` に `status: ERROR` が入って届く | 同上 |
| 車両が状態なしの知らせを送る | `agv/{id}/telemetry` に `status` が無い（ラズパイの分など） | 同上 |
| 車両が緊急停止を知らせる | `agv/{id}/emergency` が届く | 同上 |
| PC1 との接続が切れる | `agv/{id}/online` に `online: false` が届く（PC1 の遺言） | 同上 |
| 5秒届かない | 最後の telemetry から 5000 ミリ秒たつ（1秒ごとに調べる） | `heartbeatService.ts` |
| タスクの割り当て | 自動・手動でタスクを割り当てる | `dispatchService.ts` |
| タスクの取り消し | 担当のタスクを取り消し、ほかに車両に渡したタスクが無い | `taskController.ts` の `deleteTask` |
| タスクを手で終える | 担当のタスクを手で完了・失敗にし、ほかに車両に渡したタスクが無い | `taskController.ts` の `updateTask` |
| 緊急状態の解除 | オペレーターが画面で解除する（Socket.IO の `acknowledge_emergency`） | `socketService.ts` |
| Web から緊急停止 | だれかが画面で緊急停止を押す（Socket.IO の `manual_emergency_stop`） | 同上 |
| 管理者が登録 | 管理者が車両を登録する（`POST /api/vehicles`） | `agvController.ts` |

## 表

| 車両 | 車両が状態を知らせる（異常停止中以外） | 車両が異常停止中を知らせる | 車両が状態なしの知らせを送る | 車両が緊急停止を知らせる | PC1 との接続が切れる | 5秒届かない | タスクの割り当て | タスクの取り消し | タスクを手で終える | 緊急状態の解除 | Web から緊急停止 | 管理者が登録 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 未登録 | →届いた状態 [FLEET-007] | →異常停止中 [FLEET-007] | →待機中 [FLEET-001] | 無視 [FLEET-011] | 無視 | 起きないはず | 起きないはず | 起きないはず | 起きないはず | 拒否 [FLEET-034] | 拒否 [FLEET-033] | →通信断 [FLEET-040] |
| 待機中 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-001] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| 作業中 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-053] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| 充電場所で待機 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-017] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| 異常停止中 | →届いた状態 [FLEET-003] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | 無視 [FLEET-021] | 無視 [FLEET-021] | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | →待機中 [DISPATCH-104] | →待機中 [FLEET-030] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| 通信断 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | →待機中 [FLEET-005] | →異常停止中 [FLEET-010] | 無視 | 無視 | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | →待機中 [DISPATCH-104] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |

## 図

表と同じ中身を図にしたもの（表が正。食い違ったら表に合わせる）。「車両が状態を知らせる（異常停止中以外）」は、どの状態からでも届いた状態へ移るので、図では省いた。

```mermaid
stateDiagram-v2
    state "待機中" as IDLE
    state "作業中" as RUNNING
    state "充電場所で待機" as CHARGING
    state "異常停止中" as ERROR
    state "通信断" as OFFLINE
    [*] --> OFFLINE: 管理者が登録
    [*] --> IDLE: 車両から初めて知らせが届く

    IDLE --> RUNNING: タスクの割り当て
    CHARGING --> RUNNING: タスクの割り当て
    RUNNING --> IDLE: タスクの取り消し・タスクを手で終える
    CHARGING --> IDLE: タスクの取り消し・タスクを手で終える

    IDLE --> ERROR: 車両が緊急停止・異常停止中を知らせる
    RUNNING --> ERROR: 車両が緊急停止・異常停止中を知らせる
    CHARGING --> ERROR: 車両が緊急停止・異常停止中を知らせる
    OFFLINE --> ERROR: 車両が緊急停止・異常停止中を知らせる
    ERROR --> IDLE: 緊急状態の解除・タスクを手で終える
    ERROR --> RUNNING: 車両が異常停止中以外を知らせる（自動で戻る異常）

    IDLE --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    RUNNING --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    CHARGING --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    OFFLINE --> IDLE: 車両が状態なしの知らせを送る・タスクを手で終える
```
