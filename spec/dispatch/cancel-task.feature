# 段階2：今のコード（taskController.ts の deleteTask・taskProgressService.ts）から AI が書き出した。人間はまだ仕分けていない
@DISPATCH
Feature: タスクを取り消す・中止する
  目的: 要らなくなったタスクを止め、車両を次のタスクに使えるようにする
  範囲外: 車両が中止の命令を受けてからの止まり方（vehicle-control）
  状態遷移表: spec/dispatch/states/task.md

  Rule: まだ車両に渡していないタスクは、取り消すだけ

    @DISPATCH-030 @未確認
    Scenario: 割り当て待ちのタスクを取り消すと、車両には何も送らずに取り消す
      Given タスクXが PENDING である
      When オペレーターがタスクXを取り消す
      Then タスクXの状態は CANCELLED になり、終了日時に今の時刻が入る
      And タスクの履歴に「タスク「タスクX」がキャンセルされました（操作: オペレーターの名前）」が残る
      And 車両には何も送られない
      And 応答は「タスクをキャンセル（削除）しました」

  Rule: 車両に渡したタスクは、中止の命令を送って止める

    @DISPATCH-031 @未確認
    Scenario Outline: <状態> のタスクを取り消すと、車両に CANCEL_TASK を送り、車両を待機中に戻す
      Given タスクXが <状態> で、車両A（走行中）に割り当てられている
      And 車両Aはほかに ASSIGNED・IN_PROGRESS のタスクを持っていない
      When オペレーターがタスクXを取り消す
      Then タスクXの状態は CANCELLED になり、終了日時に今の時刻が入る
      And 車両Aに CANCEL_TASK の命令（タスクXの ID）が送られる
      And 車両Aの状態は待機中になる
      And 車両Aのログに WARN「タスク [タスクX] を中止しました（CANCEL_TASK, 操作: オペレーターの名前）」が残る
      And 見回りを待たずに自動割り当てが走る
      And 応答は「タスクを中止しました」

      Examples:
        | 状態 |
        | ASSIGNED |
        | IN_PROGRESS |

    @DISPATCH-033 @未確認
    Scenario Outline: 車両が <車両の状態> なら、タスクを中止しても車両の状態は変えない
      Given タスクXが ASSIGNED で、車両Aに割り当てられている
      And 車両Aは <車両の状態> である
      When オペレーターがタスクXを取り消す
      Then タスクXの状態は CANCELLED になる
      And 車両Aに CANCEL_TASK の命令が送られる
      And 車両Aの状態は <車両の状態> のままである

      Examples:
        | 車両の状態 |
        | 異常中 |
        | オフライン |

    @DISPATCH-034 @未確認
    Scenario: MQTT ブローカーにつながっていなくても、取り消しは記録し、警告を返す
      # 問い: 中止の命令が車両に届かなかったら、どうするか（届くまで送り直す、画面に出し続ける など。spec/README.md の 11.1）
      Given タスクXが IN_PROGRESS で、車両Aに割り当てられている
      And MQTT ブローカーにつながっていない
      When オペレーターがタスクXを取り消す
      Then タスクXの状態は CANCELLED になる
      And 応答に警告「MQTTブローカーに接続されていないため、中止の命令がまだ車両に届いていません」が付く

  Rule: 終わったタスクは取り消せない

    @DISPATCH-032 @未確認
    Scenario Outline: <状態> のタスクは取り消せない
      Given タスクXが <状態> である
      When オペレーターがタスクXを取り消す
      Then 409 で「既に完了・失敗・キャンセル済みのタスクです」が返り、何も変わらない

      Examples:
        | 状態 |
        | COMPLETED |
        | FAILED |
        | CANCELLED |

    @DISPATCH-035 @未確認
    Scenario: 存在しないタスクを取り消そうとすると、404 を返す
      When オペレーターが、存在しない ID のタスクを取り消す
      Then 404 で「タスクが見つかりません」が返る

  Rule: 取り消せるのは管理者とオペレーターだけ

    @DISPATCH-036 @未確認
    Scenario: 閲覧者は取り消せない
      Given ログインしているのは閲覧者（VIEWER）である
      When タスクXを取り消そうとする
      Then 403 で「この操作を行う権限がありません」が返り、タスクXは変わらない

  Rule: 取り消したタスクに、あとから車両の知らせが届いても戻さない

    @DISPATCH-075 @未確認
    Scenario Outline: <状態> のタスクに車両から進捗が届いても、無視する
      # 問い: 取り消しの書き込みと、車両からの進捗の読み込みがほぼ同時だと、進捗が取り消しを上書きすることがある。取り消したタスクには、あとから届いた進捗を必ず無視してよいか（spec/README.md の 11.1）
      Given タスクXが <状態> で、車両Aに割り当てられていた
      When 車両Aから、タスクXの status <進捗> が届く
      Then タスクXは <状態> のままで、履歴もログも増えない

      Examples:
        | 状態 | 進捗 |
        | CANCELLED | IN_PROGRESS |
        | CANCELLED | COMPLETED |
        | CANCELLED | FAILED |
        | CANCELLED | CANCELLED |
        | COMPLETED | IN_PROGRESS |
        | COMPLETED | COMPLETED |
        | COMPLETED | FAILED |
        | COMPLETED | CANCELLED |
        | FAILED | IN_PROGRESS |
        | FAILED | COMPLETED |
        | FAILED | FAILED |
        | FAILED | CANCELLED |

    @DISPATCH-037 @未確認
    Scenario: 自動割り当てが書き込む前に取り消したら、車両には何も送らない
      Given タスクXが PENDING である
      And 自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれている
      When 自動割り当てが書き込む前に、オペレーターがタスクXを取り消す
      Then タスクXは CANCELLED になり、自動割り当ての書き込みは通らない
      And 車両Aには何も送られない

    @DISPATCH-038 @未確認
    Scenario: 自動割り当てが書き込んだ直後に取り消したら、TASK_ASSIGN のあとに CANCEL_TASK を送る
      Given タスクXが PENDING である
      And 自動割り当ての見回りで、タスクXの割り当て先に車両Aが選ばれている
      When 自動割り当てが書き込んだ直後に、オペレーターがタスクXを取り消す
      Then タスクXは ASSIGNED を経て CANCELLED になる
      And 車両Aに TASK_ASSIGN と CANCEL_TASK が順に送られる
