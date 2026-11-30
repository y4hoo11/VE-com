# 段階2：今のコード（autoDispatchService.ts・autoDispatchPlan.ts・dispatchService.ts）から AI が書き出した。人間はまだ仕分けていない
@DISPATCH
Feature: 割り当て待ちのタスクを空いている車両に自動で割り当てる
  目的: オペレーターが毎回手で割り当てなくても、タスクが止まらずに流れるようにする
  範囲外: 手動の割り当て（task-lifecycle.feature）、充電の計画
  状態遷移表: spec/dispatch/states/task.md

  Background:
    Given 設定「自動割り当て」が ON である
    And 設定「割り当てない電池残量」が 20%、「バッテリー警告」が 30% である
    And 使用する地図は demo_map で、地点「Dock-A」は (0, 0)、「Dock-B」は (10, 0) にある
    And MQTT ブローカーにつながっている

  Rule: 出発地に一番近い空いている車両に割り当てる（直線距離）

    @DISPATCH-001 @未確認
    Scenario: 一番近い車両を選ぶ
      Given 車両A（待機中、電池80%、demo_map）が (10, 0) にいる
      And 車両B（待機中、電池80%、demo_map）が (5, 0) にいる
      When 出発地 Dock-A・目的地 Dock-B・自動割り当ての対象のタスクができる
      Then タスクは車両Bに割り当てられ、状態は ASSIGNED になる
      And 車両Bの状態は RUNNING になる
      And 車両Bに TASK_ASSIGN の命令（タスクの ID・タイトル・出発地・目的地）が送られる
      And タスクの履歴に「自動割り当て: 車両 [車両B] にタスクが配車されました（Dock-A まで約 5.0 m、電池 80%）」が残る

    @DISPATCH-002 @未確認
    Scenario: 距離が同じなら電池の多い車両を選ぶ
      Given 車両A（待機中、電池60%）が (0, 5) にいる
      And 車両B（待機中、電池90%）が (0, -5) にいる
      When 出発地 Dock-A のタスクができる
      Then タスクは車両Bに割り当てられる

    @DISPATCH-003 @未確認
    Scenario: 距離も電池も同じとき
      # 問い: 一覧で先に来る車両（DB から読んだ順）に割り当てている。順番は決まっていないが、これでよいか
      Given 車両A（待機中、電池80%）が (0, 5) にいる
      And 車両B（待機中、電池80%）が (0, -5) にいる
      When 出発地 Dock-A のタスクができる
      Then タスクは、車両の一覧で先に来た方に割り当てられる

    @DISPATCH-004 @未確認
    Scenario: 空いている車両がないときは待つ
      Given 車両A（異常中）だけがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「空いている車両がありません」になる

  Rule: 割り当てる順番は、優先度の高い順 → 予定日時の早い順（無いものは後）→ 作成の古い順

    @DISPATCH-005 @未確認
    Scenario: 優先度の高いタスクから割り当てる
      Given 空いている車両は車両Aの1台だけである
      And タスクX（優先度 1）とタスクY（優先度 3）が割り当て待ちである
      When 自動割り当てが走る
      Then タスクYが車両Aに割り当てられる
      And タスクXの待ちの理由は「空いている車両がありません」になる

    @DISPATCH-006 @未確認
    Scenario: 優先度が同じなら、予定日時の早いタスク、予定日時の無いタスクは後
      Given 空いている車両は車両Aの1台だけである
      And 優先度が同じタスクX（予定日時なし）とタスクY（予定日時が過去）が割り当て待ちである
      When 自動割り当てが走る
      Then タスクYが車両Aに割り当てられる

    @DISPATCH-007 @未確認
    Scenario: 優先度も予定日時も同じなら、先に作ったタスクから
      Given 空いている車両は車両Aの1台だけである
      And 優先度が同じで予定日時の無いタスクX（10:00 作成）とタスクY（09:00 作成）が割り当て待ちである
      When 自動割り当てが走る
      Then タスクYが車両Aに割り当てられる

    @DISPATCH-008 @未確認
    Scenario: 1回の見回りで、1台の車両に渡すタスクは1つまで
      Given 空いている車両は車両Aの1台だけである
      And タスクXとタスクYが割り当て待ちである
      When 自動割り当てが走る
      Then どちらか1つ（順番が先の方）だけが車両Aに割り当てられ、もう1つは「空いている車両がありません」で待つ

  Rule: 割り当てられないタスクは、理由を付けて待たせる

    @DISPATCH-009 @未確認
    Scenario: 予定日時がまだ来ていないタスクは待つ
      Given 空いている車両Aがいる
      When 予定日時が1時間後のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「予定日時になったら割り当てます」になる

    @DISPATCH-010 @未確認
    Scenario: 出発地が今の地図に無いタスクは待つ
      Given 空いている車両Aがいる
      When 出発地「Station-9」（demo_map に無い）のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「出発地「Station-9」が地図 demo_map にありません」になる

    @DISPATCH-011 @未確認
    Scenario: 目的地が今の地図に無いタスクは待つ
      Given 空いている車両Aがいる
      When 出発地 Dock-A・目的地「Station-9」（demo_map に無い）のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「目的地「Station-9」が地図 demo_map にありません」になる

    @DISPATCH-012 @未確認
    Scenario: MQTT ブローカーにつながっていないときは、どのタスクも割り当てない
      Given MQTT ブローカーにつながっていない
      And 空いている車両Aがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「MQTTブローカーにつながっていないため待っています」になる

  Rule: 自動割り当ての ON/OFF

    @DISPATCH-013 @未確認
    Scenario: 設定「自動割り当て」が OFF なら割り当てない
      Given 設定「自動割り当て」が OFF である
      And 空いている車両Aがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは PENDING のままで、待ちの理由は出ない

    @DISPATCH-014 @未確認
    Scenario: 設定「自動割り当て」の初期値は OFF
      Given 設定「自動割り当て」を一度も保存していない
      When 自動割り当てが走る
      Then 自動割り当ては OFF として扱われ、何も割り当てない

    @DISPATCH-015 @未確認
    Scenario: 自動割り当ての対象から外したタスクは割り当てない
      Given 空いている車両Aがいる
      When 自動割り当ての対象から外した（autoAssign が false の）タスクができる
      Then タスクは PENDING のままで、待ちの理由は出ない

  Rule: 空いている車両の条件（どれか1つでも当てはまる車両には自動で割り当てない）

    @DISPATCH-016 @未確認
    Scenario Outline: 割り当てられない車両
      Given 車両Aは <状態> である
      And ほかに車両はいない
      When 出発地 Dock-A のタスクができる
      Then タスクは PENDING のままで、待ちの理由は「空いている車両がありません」になる

      Examples:
        | 状態 |
        | オフライン（status が OFFLINE） |
        | 異常中（status が ERROR） |
        | 解除が必要な緊急停止を backend が覚えている（DB の status がまだ ERROR でなくても） |
        | ASSIGNED か IN_PROGRESS のタスクを持っている |
        | 手動操縦中 |
        | 電池 19%（割り当てない電池残量 20% 未満） |
        | 最後の telemetry から 3001 ミリ秒たっている |
        | 走行中（status が RUNNING） |
        | 地点へ移動・ホームへ戻るの途中（PC1 がやりかけの移動があると知らせている） |
        | 充電中（status が CHARGING）で電池 29%（バッテリー警告 30% 未満） |
        | 別の地図 warehouse_a にいる |

    @DISPATCH-017 @未確認
    Scenario: 充電中でも、電池がバッテリー警告以上なら使う
      Given 車両A（充電中、電池30%）だけがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは車両Aに割り当てられる

    @DISPATCH-018 @未確認
    Scenario: 地図を知らせてこない車両は、今の地図にいるものとみなす
      Given 車両A（待機中、電池80%、地図が不明）だけがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは車両Aに割り当てられる

    @DISPATCH-019 @未確認
    Scenario: telemetry がちょうど 3000 ミリ秒前なら使う
      Given 車両A（待機中、電池80%）の最後の telemetry が 3000 ミリ秒前である
      When 出発地 Dock-A のタスクができる
      Then タスクは車両Aに割り当てられる

  Rule: いつ割り当てるか

    @DISPATCH-020 @未確認
    Scenario: 3秒ごとに見回る
      Given 割り当て待ちのタスクがあり、空いている車両はいない
      When 車両Aが空く（ほかのきっかけは何も起きない）
      Then 3秒以内に、タスクが車両Aに割り当てられる

    @DISPATCH-021 @未確認
    Scenario Outline: 見回りを待たずに割り当てるきっかけ
      Given 割り当てできるタスクと車両がそろっている
      When <きっかけ>
      Then 3秒の見回りを待たずに、割り当てが行われる

      Examples:
        | きっかけ |
        | タスクができる |
        | タスクの内容・状態を変える |
        | タスクを中止して車両が空く |
        | 車両からタスクの完了・失敗・中止が届く |
        | 車両の状態が変わる |
        | 手動操縦が終わる |
        | 設定が変わる |
        | オペレーターが「今すぐ割り当て」を押す（POST /api/dispatch/auto/run） |

  Rule: 1つのタスクに2台、1台に2つのタスクを割り当てない

    @DISPATCH-022 @未確認 @不変
    Scenario: 1台の車両が持つ ASSIGNED・IN_PROGRESS のタスクは1つまで
      Given 車両Aが ASSIGNED のタスクXを持っている
      When 自動割り当てと手動の割り当てで、車両Aにタスクを割り当てようとする
      Then 車両Aには割り当てられず、タスクXだけを持ったままである

    @DISPATCH-023 @未確認
    Scenario: 割り当てる直前に車両の状態が変わっていたら、割り当てない
      Given 自動割り当てが車両Aを選んだ
      And その直後、割り当てを書き込む前に、車両Aが異常中になった
      When 割り当てを書き込む
      Then タスクは PENDING のままで、待ちの理由は「割り当てを決め直しています」になる
      And 次の見回りで決め直す

    @DISPATCH-024 @未確認
    Scenario: 手動の割り当て・取り消しと同時に起きたら、後から来た方は割り当てない
      Given 自動割り当てがタスクXを車両Aに割り当てようとしている
      And 同時にオペレーターがタスクXを取り消した
      When 先に取り消しが書き込まれる
      Then タスクXは CANCELLED のままで、自動割り当ては次の見回りで決め直す

  Rule: 車両への命令

    @DISPATCH-025 @未確認
    Scenario: 割り当てを書き込んだあと、命令が車両に届いたかは確かめない
      # 問い: 割り当てたのに TASK_ASSIGN が車両へ届かなかったら、割り当て待ちに戻すか（spec/README.md の 11.1）
      Given 車両Aを選び、DB にタスクの割り当てを書き込んだ
      When TASK_ASSIGN の命令が車両Aに届かない
      Then タスクは ASSIGNED のまま、車両Aは RUNNING のままである

    @DISPATCH-026 @未確認
    Scenario: 割り当てに失敗したら、エラーとして記録して待たせる
      Given 自動割り当てがタスクXを車両Aに割り当てようとしている
      When 書き込みが、同時の操作以外の理由で失敗する
      Then タスクXは PENDING のままで、待ちの理由は「割り当てに失敗しました（サーバーのログを確認してください）」になる
      And 車両Aのログに ERROR「タスク [タスクX] の自動割り当てに失敗しました」が残る
