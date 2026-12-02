# タスクの状態遷移表

今のコード（2026-11-30 の main）から AI が書き出したもの。**まだ人間が仕分けていない。**
状態と出来事の名前（骨組み）も AI の案で、仕様の PR で直してよい。

- 状態の名前は用語集（spec/glossary.md）の言葉。コードでの名前との対応も用語集にある
- マスの書き方は spec/README.md の 5章。`[ID]` はシナリオ（`spec/dispatch/*.feature`）
- `？？？` は、今のコードが何もしていないマス（そう決めたのか、考えていなかったのかが分からない）

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 自動割り当て | 自動割り当ての見回りで、このタスクの割り当て先が決まる | `autoDispatchService.ts`・`autoDispatchPlan.ts` |
| 手動の割り当て | オペレーターが車両を選んで割り当てる（`POST /api/tasks/assign`） | `taskController.ts` の `assignTask` |
| 取り消し | オペレーターが取り消す・中止する（`DELETE /api/tasks/:id`） | `taskController.ts` の `deleteTask` |
| 車両から実行中の知らせ | 車両から `agv/{id}/task` に `status: IN_PROGRESS` が届く | `taskProgressService.ts` |
| 車両から完了の知らせ | 同じく `status: COMPLETED` | 同上 |
| 車両から失敗の知らせ | 同じく `status: FAILED` | 同上 |
| 車両から中止の知らせ | 同じく `status: CANCELLED` | 同上 |
| 手動で状態を変える | オペレーターが状態を書き換える（`PATCH /api/tasks/:id` の `status`） | `taskController.ts` の `updateTask` |
| 内容の編集 | タイトル・地点・優先度・予定日時・自動割り当ての対象を変える（同じ API） | 同上 |
| 担当車両が通信断になる | 担当の車両の telemetry が5秒届かない、または `online: false` | `heartbeatService.ts`・`mqttService.ts`（タスクには触らない） |
| 受け取りが確かめられない | 割り当て・中止の命令を送ってから 5000 ミリ秒、車両から受け取りの印（割り当ては実行中の知らせ、中止は中止の知らせ）が届かない | まだ無い（2026-12-01 に決めた） |
| 再発行 | オペレーターが、同じ中身の新しいタスクを割り当て待ちで作る。元のタスクは変わらない（`POST /api/tasks/:id/reissue`） | `taskController.ts` の `reissueTask` |

## 表

| タスク | 自動割り当て | 手動の割り当て | 取り消し | 車両から実行中の知らせ | 車両から完了の知らせ | 車両から失敗の知らせ | 車両から中止の知らせ | 手動で状態を変える | 内容の編集 | 担当車両が通信断になる | 受け取りが確かめられない | 再発行 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 割り当て待ち | →割り当て済み [DISPATCH-001] | →割り当て済み [DISPATCH-050] / 拒否 [DISPATCH-051] | →取り消し済み [DISPATCH-030] | 無視 | 無視 | 無視 | 無視 | 拒否 [DISPATCH-100] | →割り当て待ち [DISPATCH-110] | 無視 | 起きないはず | 拒否 [DISPATCH-121] |
| 割り当て済み | 起きないはず | 拒否 [DISPATCH-052] | →取り消し済み [DISPATCH-031] | →実行中 [DISPATCH-070] | →完了 [DISPATCH-071] | →失敗 [DISPATCH-072] | →取り消し済み [DISPATCH-073] | →実行中 [DISPATCH-101] / →失敗 [DISPATCH-104] / 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 割り当て済みのまま [DISPATCH-080] | →割り当て待ち [DISPATCH-027] | 拒否 [DISPATCH-121] |
| 実行中 | 起きないはず | 拒否 [DISPATCH-052] | →取り消し済み [DISPATCH-031] | →実行中 [DISPATCH-074] / →実行中 [DISPATCH-079] | →完了 [DISPATCH-071] | →失敗 [DISPATCH-072] | →取り消し済み [DISPATCH-073] | →完了 [DISPATCH-103] / →失敗 [DISPATCH-104] / 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 実行中のまま、画面に出し続ける [DISPATCH-081] | 起きないはず | 拒否 [DISPATCH-121] |
| 完了 | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-075] / 手で終えたあとなら、そのまま緊急停止の命令 [DISPATCH-107] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] / 手で終えたあとなら、受け取りを記録 [DISPATCH-105] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 | 手で終えたあとなら、画面に出し続ける [DISPATCH-106] | 拒否 [DISPATCH-121] |
| 失敗 | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-075] / 手で終えたあとなら、そのまま緊急停止の命令 [DISPATCH-107] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] / 手で終えたあとなら、受け取りを記録 [DISPATCH-105] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 | 手で終えたあとなら、画面に出し続ける [DISPATCH-106] | →失敗 [DISPATCH-120] / 拒否 [DISPATCH-124] |
| 取り消し済み | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-042] / 取り消し済みのまま緊急停止の命令 [DISPATCH-041] | →完了 [DISPATCH-043] | 無視 [DISPATCH-042] [DISPATCH-044] | →取り消し済み（受け取りを記録） [DISPATCH-039] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 | →取り消し済み（画面に出し続ける） [DISPATCH-040] | →取り消し済み [DISPATCH-120] / 拒否 [DISPATCH-124] |

## 表に書けないこと

- **手動で状態を変える** の割り当て済み・実行中のマスは、行き先によって分かれる。割り当て済みからは実行中と失敗、実行中からは完了と失敗へ移れる（DISPATCH-101・103・104）。それ以外は拒否（DISPATCH-102）
- **手で終えたとき**（完了・失敗）も、取り消しと同じく車両に中止の命令を送り、受け取りを確かめる（DISPATCH-103〜107）
- **取り消し済みに実行中の知らせ** が届いたときは、中止の命令から 5000 ミリ秒のうち（車両の中止の知らせがまだ）なら行き違いとして無視する（DISPATCH-042）。それより後なら、中止したのに進めているので異常として緊急停止の命令を送る（DISPATCH-041）
- **車両から中身のおかしな進捗**（状態が入っていない・知らない値・割り当て待ち・割り当て済み）は、表の出来事に入れていない。どの状態でも無視し、開発者向けの記録に警告を残す（DISPATCH-078）
- **再発行**は、元のタスクの状態を変えず、新しいタスクを割り当て待ちで作る（DISPATCH-120）。同じタスクからは1回だけで、2回目は拒否する（DISPATCH-124。ほぼ同時に押したときは DISPATCH-125）。表では元のタスクが同じ状態にとどまるマスとして書いた
- **車両の状態**も一緒に変わる。割り当てで作業中、取り消しと手で終えたときに待機中（車両が作業中のときだけ。異常停止中・通信断なら変えない）。車両から完了などの知らせが届いたときは、タスクの側では車両の状態を変えない（車両の定期報告で変わる）。それぞれシナリオの `Then` に書いた。車両の状態の移り方は spec/fleet-monitoring/states/vehicle.md

## 図

表と同じ中身を図にしたもの（表が正。食い違ったら表に合わせる）。拒否・無視のマスは図に描いていない。

```mermaid
stateDiagram-v2
    state "割り当て待ち" as PENDING
    state "割り当て済み" as ASSIGNED
    state "実行中" as IN_PROGRESS
    state "完了" as COMPLETED
    state "失敗" as FAILED
    state "取り消し済み" as CANCELLED
    [*] --> PENDING: タスクを作る
    PENDING --> PENDING: 内容の編集
    PENDING --> ASSIGNED: 自動割り当て・手動の割り当て
    PENDING --> CANCELLED: 取り消し
    ASSIGNED --> PENDING: 受け取りが確かめられない

    ASSIGNED --> IN_PROGRESS: 車両から実行中の知らせ・手動で状態を変える
    ASSIGNED --> COMPLETED: 車両から完了の知らせ
    ASSIGNED --> FAILED: 車両から失敗の知らせ・手動で状態を変える
    ASSIGNED --> CANCELLED: 取り消し（中止）・車両から中止の知らせ

    IN_PROGRESS --> IN_PROGRESS: 車両から実行中の知らせ（段階が変わる）
    IN_PROGRESS --> COMPLETED: 車両から完了の知らせ・手動で状態を変える
    IN_PROGRESS --> FAILED: 車両から失敗の知らせ・手動で状態を変える
    IN_PROGRESS --> CANCELLED: 取り消し（中止）・車両から中止の知らせ

    COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> COMPLETED: 車両から完了の知らせ
    CANCELLED --> [*]

    note right of IN_PROGRESS
        担当車両が通信断になっても
        タスクはそのまま（DISPATCH-080・081）
    end note
```
- **同時に起きる操作**（自動と手動の割り当て、割り当てと取り消し）は、DISPATCH-022〜024 に書いた
