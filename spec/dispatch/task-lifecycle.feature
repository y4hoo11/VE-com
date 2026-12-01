# 段階2：今のコード（taskController.ts・dispatchService.ts・taskProgressService.ts）から AI が書き出した。人間はまだ仕分けていない
# 試しの作り直し（自動割り当て・取り消し）の範囲外だが、タスクの状態遷移表のマスを埋めるために書き出した
@DISPATCH
Feature: タスクの手動の割り当て・車両からの進捗・状態と内容の変更
  目的: タスクが作られてから終わるまでの、自動割り当てと取り消し以外の移り方を決める
  範囲外: 自動割り当て（auto-assign.feature）、取り消し（cancel-task.feature）
  状態遷移表: spec/dispatch/states/task.md

  Background:
    Given 設定「割り当てない電池残量」が 20% である

  Rule: 管理者・オペレーターは、割り当て待ちのタスクを、割り当てられる車両に手で割り当てられる

    @DISPATCH-050 @未確認
    Scenario: 割り当て待ちのタスクを、選んだ車両に割り当てる
      Given タスクXが PENDING である
      And 車両A（待機中、電池80%）はタスクを持っていない
      When オペレーターがタスクXを車両Aに割り当てる
      Then タスクXの状態は ASSIGNED になり、担当は車両Aになる
      And 車両Aの状態は走行中になる
      And 車両Aに TASK_ASSIGN の命令が送られる
      And タスクの履歴に「割り当て: 車両 [車両A] にタスクが配車されました」が残る

    @DISPATCH-051 @未確認
    Scenario Outline: 車両が <状態> なら、手動でも割り当てられない
      Given タスクXが PENDING である
      And 車両Aは <状態> である
      When オペレーターがタスクXを車両Aに割り当てる
      Then 409 で「この車両は<理由>のため割り当てられません」が返り、何も変わらない

      Examples:
        | 状態 | 理由 |
        | オフライン | オフライン |
        | 異常中 | 異常中 |
        | 解除待ちの緊急停止がある | 緊急停止中 |
        | ASSIGNED のタスクを持っている | 別のタスクを実行中 |
        | 手動操縦中 | 手動操縦中 |
        | 電池 19% | 電池残量が 20% 未満 |

    @DISPATCH-053 @未確認
    Scenario Outline: 自動割り当てなら避ける車両でも、手動なら割り当てられる
      # 問い: 自動割り当ては避けるが、人が選んだなら割り当ててよい、という分け方でよいか
      Given タスクXが PENDING である
      And 車両A（電池80%、タスクなし）は <状態> である
      When オペレーターがタスクXを車両Aに割り当てる
      Then タスクXは車両Aに割り当てられる

      Examples:
        | 状態 |
        | 走行中（地点へ移動などの途中） |
        | 充電中で電池 25%（バッテリー警告 30% 未満） |
        | 別の地図にいる |
        | 最後の telemetry から 4 秒たっている（まだオフラインではない） |

    @DISPATCH-052 @未確認
    Scenario Outline: 割り当て待ちでないタスクは割り当てられない
      Given タスクXが <状態> である
      When オペレーターがタスクXを車両Aに割り当てる
      Then 409 で「このタスクは割り当て待ちではありません」が返り、何も変わらない

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |
        | COMPLETED |
        | FAILED |
        | CANCELLED |

    @DISPATCH-054 @未確認
    Scenario: 存在しないタスクを割り当てようとすると、404 を返す
      Given 車両Aは登録済みである
      When オペレーターが、存在しない ID のタスクを車両Aに割り当てる
      Then 404 で「タスクが見つかりません」が返る

    @DISPATCH-056 @未確認
    Scenario: 存在しない車両に割り当てようとすると、404 を返す
      Given タスクXが PENDING である
      When オペレーターがタスクXを、存在しない ID の車両に割り当てる
      Then 404 で「車両が見つかりません」が返る

    @DISPATCH-055 @未確認
    Scenario Outline: 閲覧者は<操作>ことができない
      Given ログインしているのは閲覧者（VIEWER）である
      When 閲覧者が「<操作>」の操作をする
      Then 403 で「この操作を行う権限がありません」が返る

      Examples:
        | 操作 |
        | タスクを作る |
        | タスクを割り当てる |
        | タスクの状態を変える |
        | タスクの内容を変える |

  Rule: タスクの状態を、担当車両から届いた進捗（agv/{id}/task）に合わせる

    @DISPATCH-070 @未確認
    Scenario: 車両から IN_PROGRESS が届いたら、タスクを実行中にする
      Given タスクXが ASSIGNED で、車両Aに割り当てられている
      When 車両Aから、タスクXの status IN_PROGRESS・phase TO_START が届く
      Then タスクXの状態は IN_PROGRESS になり、開始日時に今の時刻が入る（まだ入っていなければ）
      And タスクの履歴に「出発地へ移動中」が残る
      And 車両Aのログに INFO「タスク「タスクX」: 出発地へ移動中」が残る

    @DISPATCH-074 @未確認
    Scenario: 同じ段階の進捗が続けて届いたら、進捗の値だけを変え、履歴は増やさない
      Given タスクXが IN_PROGRESS・phase TO_START で、車両Aに割り当てられている
      When 車両Aから、タスクXの status IN_PROGRESS・phase TO_START・progress 40 が届く
      Then 画面の進捗だけが 40% に変わり、タスクの履歴とログは増えない

    @DISPATCH-079 @未確認
    Scenario: 段階の変わった進捗が届いたら、履歴に残す
      Given タスクXが IN_PROGRESS・phase TO_START で、車両Aに割り当てられている
      When 車両Aから、タスクXの status IN_PROGRESS・phase LOADING が届く
      Then タスクXの状態は IN_PROGRESS のままである
      And タスクの履歴に「荷積み中」が残る

    @DISPATCH-071 @未確認
    Scenario Outline: 車両から COMPLETED が届いたら、タスクを完了にする
      Given タスクXが <状態> で、車両Aに割り当てられている
      When 車両Aから、タスクXの status COMPLETED が届く
      Then タスクXの状態は COMPLETED になり、終了日時に今の時刻が入る
      And 車両Aのログに INFO「タスク「タスクX」: 完了しました」が残る
      And 車両Aの状態は、タスクの側では変えない（車両の telemetry で変わる）
      And 見回りを待たずに自動割り当てが走る

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |

    @DISPATCH-072 @未確認
    Scenario Outline: 車両から FAILED が届いたら、タスクを失敗にする
      Given タスクXが <状態> で、車両Aに割り当てられている
      When 車両Aから、タスクXの status FAILED と message「経路が見つかりません」が届く
      Then タスクXの状態は FAILED になり、終了日時に今の時刻が入る
      And 車両Aのログに ERROR「タスク「タスクX」: 失敗しました（経路が見つかりません）」が残る

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |

    @DISPATCH-073 @未確認
    Scenario Outline: 車両から CANCELLED が届いたら、タスクを取り消し済みにする
      Given タスクXが <状態> で、車両Aに割り当てられている
      When 車両Aから、タスクXの status CANCELLED が届く
      Then タスクXの状態は CANCELLED になり、終了日時に今の時刻が入る
      And 車両Aのログに INFO「タスク「タスクX」: 中止されました」が残る

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |

    @DISPATCH-076 @未確認
    Scenario: 担当でない車両から届いた進捗は無視する
      Given タスクXは車両Aに割り当てられている
      When 車両Bから、タスクXの進捗が届く
      Then 無視し、タスクXは変わらない（サーバーのログに警告だけ出す）

    @DISPATCH-077 @未確認
    Scenario: DB に無いタスクの進捗は無視する
      When 車両Aから、存在しないタスク ID の進捗が届く
      Then 無視する

    @DISPATCH-078 @未確認
    Scenario: 実行中のタスクに車両から ASSIGNED が届いたら、ASSIGNED に戻す
      # 問い: status が無い・知らない値なら IN_PROGRESS とみなしている。また、車両から PENDING や ASSIGNED が届くと、そのとおりに書き換える（IN_PROGRESS から ASSIGNED に戻ることもある）。これでよいか
      Given タスクXが IN_PROGRESS で、車両Aに割り当てられている
      When 車両Aから、タスクXの status ASSIGNED が届く
      Then タスクXの状態は ASSIGNED に戻る

  Rule: 手で状態を変えるときは、決められた行き先にだけ変えられる（PATCH /api/tasks/:id の status）

    @DISPATCH-100 @未確認
    Scenario: 割り当て待ちのタスクの状態は、手では変えられない
      Given タスクXが PENDING である
      When オペレーターがタスクXの状態を IN_PROGRESS に変える
      Then 409 で「ステータスを PENDING から IN_PROGRESS には変更できません」が返る

    @DISPATCH-101 @未確認
    Scenario: 割り当て済みのタスクは、手で実行中にできる
      Given タスクXが ASSIGNED である
      When オペレーターがタスクXの状態を IN_PROGRESS に変える
      Then タスクXの状態は IN_PROGRESS になり、開始日時に今の時刻が入る（まだ入っていなければ）
      And タスクの履歴に「ステータスを ASSIGNED → IN_PROGRESS に変更しました」が残る

    @DISPATCH-103 @未確認
    Scenario: 実行中のタスクを、手で完了にする
      Given タスクXが IN_PROGRESS で、車両Aに割り当てられている
      And 車両Aはほかに ASSIGNED・IN_PROGRESS のタスクを持っていない
      When オペレーターがタスクXの状態を COMPLETED に変える
      Then タスクXの状態は COMPLETED になり、終了日時に今の時刻が入る
      And 車両Aの状態は待機中になる

    @DISPATCH-104 @未確認
    Scenario Outline: 割り当て済み・実行中のタスクを、手で失敗にする
      # 問い: 取り消しのときと違い、車両が異常中・オフラインでも IDLE に戻している。これでよいか（DISPATCH-033 と食い違う）
      Given タスクXが <状態> で、車両A（異常中）に割り当てられている
      When オペレーターがタスクXの状態を FAILED に変える
      Then タスクXの状態は FAILED になり、終了日時に今の時刻が入る
      And 車両Aの状態は待機中になる
      And 車両には何も送られない

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |

    @DISPATCH-102 @未確認
    Scenario Outline: 決められた行き先以外には変えられない
      Given タスクXが <今> である
      When オペレーターがタスクXの状態を <行き先> に変える
      Then 409 で「ステータスを <今> から <行き先> には変更できません」が返る

      Examples:
        | 今 | 行き先 |
        | ASSIGNED | COMPLETED |
        | IN_PROGRESS | ASSIGNED |
        | COMPLETED | IN_PROGRESS |
        | FAILED | COMPLETED |
        | CANCELLED | PENDING |

  Rule: 内容（タイトル・地点・優先度・予定日時・自動割り当ての対象）を変えられるのは、割り当て待ちのタスクだけ

    @DISPATCH-110 @未確認
    Scenario: 割り当て待ちのタスクは内容を変えられ、すぐに自動割り当てを試す
      Given タスクXが PENDING である
      When オペレーターがタスクXの優先度と目的地を変える
      Then タスクXの内容が変わり、状態は PENDING のままである
      And タスクの履歴に「タスク内容を編集しました: priority, targetLocation」が残る
      And 見回りを待たずに自動割り当てが走る

    @DISPATCH-111 @未確認
    Scenario Outline: 車両に渡したあとのタスクの内容は変えられない
      Given タスクXが <状態> である
      When オペレーターがタスクXのタイトルを変える
      Then 409 で「配車済みのタスクは内容を編集できません」が返る

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |
        | COMPLETED |
        | FAILED |
        | CANCELLED |
