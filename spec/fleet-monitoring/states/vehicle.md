# 車両の状態遷移表

段階2（spec/README.md の 18章）で、今のコード（2026-11-30 の main）から AI が書き出したもの。**まだ人間が仕分けていない。**
状態と出来事の名前（骨組み）も AI の案で、仕様の PR で直してよい。

- backend が持つ車両の状態は、**車両が知らせてきた事実の写し**（spec/README.md の 10章）。ただし、タスクの割り当て・取り消しや緊急状態の解除のように、backend が自分で書き換える出来事もある
- 状態は DB の `vehicles.status`。画面と仕様では、用語集（spec/glossary.md）の言葉で呼ぶ

| 状態 | 用語 |
|---|---|
| `IDLE` | 待機中 |
| `RUNNING` | 走行中 |
| `CHARGING` | 充電中 |
| `ERROR` | 異常中 |
| `OFFLINE` | オフライン |
| （DB に行が無い） | 未登録 |

- マスの書き方は spec/README.md の 6章。`[ID]` はシナリオ（`spec/fleet-monitoring/*.feature`、`spec/dispatch/*.feature`）
- 【仮】のテスト用の「手動でオンライン・オフラインにする」（`POST /api/vehicles/:id/test-online`）は、実機の確認のあとで消すので、表に入れていない

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 車両が状態を送信（異常以外） | `agv/{id}/telemetry` に `status`（IDLE・RUNNING・CHARGING・OFFLINE）が入って届く | `mqttService.ts` |
| 車両が ERROR を送信 | `agv/{id}/telemetry` に `status: ERROR` が入って届く | 同上 |
| 車両が状態なしで送信 | `agv/{id}/telemetry` に `status` が無い（ラズパイの分など） | 同上 |
| 車両が緊急停止を送信 | `agv/{id}/emergency` が届く | 同上 |
| PC1 との接続が切れる | `agv/{id}/online` に `online: false` が届く（PC1 の遺言） | 同上 |
| 5秒届かない | 最後の telemetry から 5000 ミリ秒たつ（1秒ごとに調べる） | `heartbeatService.ts` |
| タスクの割り当て | 自動・手動でタスクを割り当てる | `dispatchService.ts` |
| タスクの取り消し | 担当のタスクを取り消し、ほかに車両に渡したタスクが無い | `taskController.ts` の `deleteTask` |
| タスクを手で終える | 担当のタスクを手で完了・失敗にし、ほかに車両に渡したタスクが無い | `taskController.ts` の `updateTask` |
| 緊急状態の解除 | オペレーターが画面で解除する（Socket.IO の `acknowledge_emergency`） | `socketService.ts` |
| Web から緊急停止 | だれかが画面で緊急停止を押す（Socket.IO の `manual_emergency_stop`） | 同上 |
| 管理者が登録 | 管理者が車両を登録する（`POST /api/vehicles`） | `agvController.ts` |

## 表

| 車両 | 車両が状態を送信（異常以外） | 車両が ERROR を送信 | 車両が状態なしで送信 | 車両が緊急停止を送信 | PC1 との接続が切れる | 5秒届かない | タスクの割り当て | タスクの取り消し | タスクを手で終える | 緊急状態の解除 | Web から緊急停止 | 管理者が登録 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 未登録 | →届いた状態 [FLEET-007] | →ERROR [FLEET-007] | →IDLE [FLEET-001] | 無視 [FLEET-011] | 無視 | 起きないはず | 起きないはず | 起きないはず | 起きないはず | 拒否 [FLEET-034] | 拒否 [FLEET-033] | →OFFLINE [FLEET-040] |
| IDLE | →届いた状態 [FLEET-002] | →ERROR [FLEET-004] | 無視 [FLEET-006] | →ERROR [FLEET-010] | →OFFLINE [FLEET-020] | →OFFLINE [FLEET-022] | →RUNNING [DISPATCH-001] | →IDLE [DISPATCH-031] | →IDLE [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| RUNNING | →届いた状態 [FLEET-002] | →ERROR [FLEET-004] | 無視 [FLEET-006] | →ERROR [FLEET-010] | →OFFLINE [FLEET-020] | →OFFLINE [FLEET-022] | →RUNNING [DISPATCH-053] | →IDLE [DISPATCH-031] | →IDLE [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| CHARGING | →届いた状態 [FLEET-002] | →ERROR [FLEET-004] | 無視 [FLEET-006] | →ERROR [FLEET-010] | →OFFLINE [FLEET-020] | →OFFLINE [FLEET-022] | →RUNNING [DISPATCH-017] | →IDLE [DISPATCH-031] | →IDLE [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| ERROR | →届いた状態 [FLEET-003] | →ERROR [FLEET-004] | 無視 [FLEET-006] | →ERROR [FLEET-010] | 無視 [FLEET-021] | 無視 [FLEET-021] | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | →IDLE [DISPATCH-104] | →IDLE [FLEET-030] | 無視 [FLEET-032] | 拒否 [FLEET-041] |
| OFFLINE | →届いた状態 [FLEET-002] | →ERROR [FLEET-004] | →IDLE [FLEET-005] | →ERROR [FLEET-010] | 無視 | 無視 | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | →IDLE [DISPATCH-104] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] |

## 図

表と同じ中身を図にしたもの（表が正。食い違ったら表に合わせる）。「車両が状態を送信（異常以外）」は、どの状態からでも届いた状態へ移るので、図では省いた。

```mermaid
stateDiagram-v2
    [*] --> OFFLINE: 管理者が登録
    [*] --> IDLE: 車両が送信（初めて届く）

    IDLE --> RUNNING: タスクの割り当て
    CHARGING --> RUNNING: タスクの割り当て
    RUNNING --> IDLE: タスクの取り消し・タスクを手で終える
    CHARGING --> IDLE: タスクの取り消し・タスクを手で終える

    IDLE --> ERROR: 車両が緊急停止・ERROR を送信
    RUNNING --> ERROR: 車両が緊急停止・ERROR を送信
    CHARGING --> ERROR: 車両が緊急停止・ERROR を送信
    OFFLINE --> ERROR: 車両が緊急停止・ERROR を送信
    ERROR --> IDLE: 緊急状態の解除・タスクを手で終える
    ERROR --> RUNNING: 車両が異常以外を送信（自動で戻る異常）

    IDLE --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    RUNNING --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    CHARGING --> OFFLINE: 5秒届かない・PC1 との接続が切れる
    OFFLINE --> IDLE: 車両が状態なしで送信・タスクを手で終える
```
