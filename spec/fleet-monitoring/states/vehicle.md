# 車両の状態遷移表

今のコード（2026-11-30 の main）から AI が書き出したもの。**まだ人間が仕分けていない。**
状態と出来事の名前（骨組み）も AI の案で、仕様の PR で直してよい。

- 運行管理システムが持つ車両の状態は、**車両が知らせてきた事実の写し**（docs/architecture.md の 10.2）。ただし、タスクの割り当て・取り消しや緊急状態の解除のように、運行管理システムが自分で書き換える出来事もある
- 状態の名前は用語集（spec/glossary.md）の言葉。コードでの名前との対応も用語集にある
- マスの書き方は spec/README.md の 5章。`[ID]` はシナリオ（`spec/fleet-monitoring/*.feature`、`spec/dispatch/*.feature`）
- テスト用の「手でつながっている扱い・通信断にする」は消さずに残すので（2026-12-04 に決めた）、表に入れた

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 車両が状態を知らせる（異常停止中以外） | `agv/{id}/telemetry` に `status`（`IDLE`・`RUNNING`・`CHARGING`・`OFFLINE`）が入って届く | `mqttService.ts` |
| 車両が異常停止中を知らせる | `agv/{id}/telemetry` に `status: ERROR` が入って届く | 同上 |
| 車両が状態なしの知らせを送る | `agv/{id}/telemetry` に `status` が無い（ラズパイの分など）。通信断から戻すのにも、5秒の見張りにも使わない（FLEET-005・083） | 同上 |
| 車両が緊急停止を知らせる | `agv/{id}/emergency` が届く | 同上 |
| 車両との接続が切れる | `agv/{id}/online` に `online: false` が届く（PC1 の遺言） | 同上 |
| 定期報告が5秒届かない | 最後の `status` の入った telemetry から 5000 ミリ秒たつ（1秒ごとに調べる） | `heartbeatService.ts` |
| タスクの割り当て | 自動・手動でタスクを割り当てる | `dispatchService.ts` |
| タスクの取り消し | 担当のタスクを取り消し、ほかに車両に渡したタスクが無い | `taskController.ts` の `deleteTask` |
| タスクを手で終える | 担当のタスクを手で完了・失敗にし、ほかに車両に渡したタスクが無い | `taskController.ts` の `updateTask` |
| 緊急状態の解除 | オペレーターが画面で解除する（Socket.IO の `acknowledge_emergency`） | `socketService.ts` |
| Web から緊急停止 | だれかが画面で緊急停止を押す（Socket.IO の `manual_emergency_stop`） | 同上 |
| 管理者が登録 | 管理者が車両を登録する（`POST /api/vehicles`） | `agvController.ts` |
| 手でつながっている扱いにする | 管理者がテストのために切り替える（`testOnline`） | 同上 |
| 手で通信断にする | 管理者がテストのために切り替える | 同上 |

## 表

| 車両 | 車両が状態を知らせる（異常停止中以外） | 車両が異常停止中を知らせる | 車両が状態なしの知らせを送る | 車両が緊急停止を知らせる | 車両との接続が切れる | 定期報告が5秒届かない | タスクの割り当て | タスクの取り消し | タスクを手で終える | 緊急状態の解除 | Web から緊急停止 | 管理者が登録 | 手でつながっている扱いにする | 手で通信断にする |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 未登録 | 未登録のまま（登録を待っている車両として示す） [FLEET-007] | 未登録のまま（登録を待っている車両として示す） [FLEET-007] | 未登録のまま（登録を待っている車両として示す） [FLEET-001] | 無視 [FLEET-011] | 無視 | 起きないはず | 起きないはず | 起きないはず | 起きないはず | 拒否 [FLEET-034] | 拒否 [FLEET-033] | →通信断 [FLEET-040] | 起きないはず | 起きないはず |
| 待機中 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-001] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] | 無視 | →通信断 [FLEET-108] |
| 作業中 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-053] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] | 無視 [FLEET-107] | →通信断 [FLEET-108] |
| 充電場所で待機 | →届いた状態 [FLEET-002] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断 [FLEET-020] | →通信断 [FLEET-022] | →作業中 [DISPATCH-017] | →待機中 [DISPATCH-031] | →待機中 [DISPATCH-103] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] | 無視 | →通信断 [FLEET-108] |
| 異常停止中 | →届いた状態 [FLEET-003] / 解除の操作が要る異常なら、異常停止中のまま [FLEET-009] | →異常停止中 [FLEET-004] | 無視 [FLEET-006] | →異常停止中 [FLEET-010] | →通信断（異常の原因と解除待ちの緊急停止は覚えたまま） [FLEET-125] | 無視 [FLEET-021] | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | 無視 [DISPATCH-104] | →待機中 [FLEET-030] | 無視 [FLEET-032] | 拒否 [FLEET-041] | 拒否 [FLEET-069] | 拒否 [FLEET-069] |
| 通信断 | →届いた状態 [FLEET-008] / 解除の操作が要る異常を覚えていれば、異常停止中 [FLEET-126] | →異常停止中 [FLEET-008] | 無視（値だけ写す） [FLEET-005] | →異常停止中 [FLEET-010] | 無視 | 無視 | 拒否 [DISPATCH-051] | 無視 [DISPATCH-033] | 無視 [DISPATCH-104] | 拒否 [FLEET-031] | 無視 [FLEET-032] | 拒否 [FLEET-041] | →待機中 [FLEET-068] | 無視 |

## 表に書けないこと

- **充電中** は車両の状態ではなく、オペレーターが付け外しする印なので、表に入れていない。付けられるのは充電場所で待機の車両だけで、付けても外しても車両の状態は変わらない（FLEET-050〜055、DISPATCH-057）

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
    OFFLINE --> IDLE: 管理者が手でつながっている扱いにする

    IDLE --> RUNNING: タスクの割り当て
    CHARGING --> RUNNING: タスクの割り当て
    RUNNING --> IDLE: タスクの取り消し・タスクを手で終える
    CHARGING --> IDLE: タスクの取り消し・タスクを手で終える

    IDLE --> ERROR: 車両が緊急停止・異常停止中を知らせる
    RUNNING --> ERROR: 車両が緊急停止・異常停止中を知らせる
    CHARGING --> ERROR: 車両が緊急停止・異常停止中を知らせる
    OFFLINE --> ERROR: 車両が緊急停止・異常停止中を知らせる
    ERROR --> IDLE: 緊急状態の解除
    ERROR --> RUNNING: 車両が異常停止中以外を知らせる（自動で戻る異常）

    IDLE --> OFFLINE: 定期報告が5秒届かない・車両との接続が切れる
    RUNNING --> OFFLINE: 定期報告が5秒届かない・車両との接続が切れる
    CHARGING --> OFFLINE: 定期報告が5秒届かない・車両との接続が切れる
    ERROR --> OFFLINE: 車両との接続が切れる（異常の原因は覚えたまま）
    IDLE --> OFFLINE: 管理者が手で通信断にする
```
