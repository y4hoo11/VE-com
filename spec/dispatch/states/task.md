# タスクの状態遷移表

段階2（spec/README.md の 18章）で、今のコード（2026-11-30 の main）から AI が書き出したもの。**まだ人間が仕分けていない。**
状態と出来事の名前（骨組み）も AI の案で、仕様の PR で直してよい。

- 状態は DB の `tasks.status`（`PENDING` `ASSIGNED` `IN_PROGRESS` `COMPLETED` `FAILED` `CANCELLED`）
- マスの書き方は spec/README.md の 6章。`[ID]` はシナリオ（`spec/dispatch/*.feature`）
- `？？？` は、今のコードが何もしていないマス（そう決めたのか、考えていなかったのかが分からない）

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 自動割り当て | 自動割り当ての見回りで、このタスクの割り当て先が決まる | `autoDispatchService.ts`・`autoDispatchPlan.ts` |
| 手動の割り当て | オペレーターが車両を選んで割り当てる（`POST /api/tasks/assign`） | `taskController.ts` の `assignTask` |
| 取り消し | オペレーターが取り消す・中止する（`DELETE /api/tasks/:id`） | `taskController.ts` の `deleteTask` |
| 車両から進行中 | 車両から `agv/{id}/task` で `status: IN_PROGRESS` が届く | `taskProgressService.ts` |
| 車両から完了 | 同じく `status: COMPLETED` | 同上 |
| 車両から失敗 | 同じく `status: FAILED` | 同上 |
| 車両から中止 | 同じく `status: CANCELLED` | 同上 |
| 手動で状態を変える | オペレーターが状態を書き換える（`PATCH /api/tasks/:id` の `status`） | `taskController.ts` の `updateTask` |
| 内容の編集 | タイトル・地点・優先度・予定日時・自動割り当ての対象を変える（同じ API） | 同上 |
| 担当車両がオフラインになる | 担当の車両の telemetry が5秒届かない、または `online: false` | `heartbeatService.ts`・`mqttService.ts`（タスクには触らない） |

## 表

| タスク | 自動割り当て | 手動の割り当て | 取り消し | 車両から進行中 | 車両から完了 | 車両から失敗 | 車両から中止 | 手動で状態を変える | 内容の編集 | 担当車両がオフラインになる |
|---|---|---|---|---|---|---|---|---|---|---|
| PENDING | →ASSIGNED [DISPATCH-001] | →ASSIGNED [DISPATCH-050] / 拒否 [DISPATCH-051] | →CANCELLED [DISPATCH-030] | 無視 | 無視 | 無視 | 無視 | 拒否 [DISPATCH-100] | →PENDING [DISPATCH-110] | 無視 |
| ASSIGNED | 起きないはず | 拒否 [DISPATCH-052] | →CANCELLED [DISPATCH-031] | →IN_PROGRESS [DISPATCH-070] | →COMPLETED [DISPATCH-071] | →FAILED [DISPATCH-072] | →CANCELLED [DISPATCH-073] | →IN_PROGRESS [DISPATCH-101] / →FAILED [DISPATCH-104] / 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | ？？？ |
| IN_PROGRESS | 起きないはず | 拒否 [DISPATCH-052] | →CANCELLED [DISPATCH-031] | →IN_PROGRESS [DISPATCH-074] | →COMPLETED [DISPATCH-071] | →FAILED [DISPATCH-072] | →CANCELLED [DISPATCH-073] | →COMPLETED [DISPATCH-103] / →FAILED [DISPATCH-104] / 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | ？？？ |
| COMPLETED | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 |
| FAILED | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 |
| CANCELLED | 起きないはず | 拒否 [DISPATCH-052] | 拒否 [DISPATCH-032] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 無視 [DISPATCH-075] | 拒否 [DISPATCH-102] | 拒否 [DISPATCH-111] | 無視 |

## 表に書けないこと

- **手動で状態を変える** の ASSIGNED・IN_PROGRESS のマスは、行き先によって分かれる。ASSIGNED からは IN_PROGRESS と FAILED、IN_PROGRESS からは COMPLETED と FAILED へ移れる（DISPATCH-101・103・104）。それ以外は拒否（DISPATCH-102）
- **車両の状態**（`vehicles.status`）も一緒に変わる。割り当てで RUNNING、取り消しと手動の完了・失敗で IDLE。車両から完了などが届いたときは、タスクの側では車両の状態を変えない（車両の telemetry で変わる）。それぞれシナリオの `Then` に書いた
- **同時に起きる操作**（自動と手動の割り当て、割り当てと取り消し）は、DISPATCH-022〜024 に書いた
