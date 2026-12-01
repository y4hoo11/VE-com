# 段階2：今のコード（mqttService.ts・heartbeatService.ts・socketService.ts・agvController.ts）から AI が書き出した。人間はまだ仕分けていない
# タスクの割り当て・取り消しで車両の状態が変わるところは、spec/dispatch/ のシナリオにある
@FLEET
Feature: 車両の状態を、車両からの知らせとオペレーターの操作で更新する
  目的: 画面と自動割り当てが、車両の今の状態（待機中・走行中・充電中・異常中・オフライン）を正しく使えるようにする
  範囲外: タスクの割り当て・取り消しによる変化（spec/dispatch/）、緊急停止のラッチの細かい決まり（spec/safety/）
  状態遷移表: spec/fleet-monitoring/states/vehicle.md

  Rule: 車両から届いた telemetry の状態を、そのまま写す

    @FLEET-001 @未確認
    Scenario: 未登録の車両から telemetry が届いたら、登録する
      Given 車両「AGV-05」は未登録である
      When AGV-05 から telemetry（status なし、電池 70%、name「5号機」）が届く
      Then AGV-05 が登録され、状態は待機中、電池 70%、表示名は「5号機」になる

    @FLEET-007 @未確認
    Scenario Outline: 未登録の車両から、状態の入った telemetry が届いたら、その状態で登録する
      Given 車両「AGV-05」は未登録である
      When AGV-05 から telemetry（status <届いた状態>）が届く
      Then AGV-05 が登録され、状態は <届いた状態> になる

      Examples:
        | 届いた状態 |
        | IDLE |
        | RUNNING |
        | CHARGING |
        | ERROR |

    @FLEET-002 @未確認
    Scenario Outline: 車両が状態を送信したら、その状態にする
      Given 車両Aは <今> である
      When 車両Aから telemetry（status <届いた状態>）が届く
      Then 車両Aの状態は <届いた状態> になり、最後に届いた時刻が今になる

      Examples:
        | 今 | 届いた状態 |
        | 待機中 | RUNNING |
        | 走行中 | IDLE |
        | 待機中 | CHARGING |
        | オフライン | RUNNING |

    @FLEET-003 @未確認
    Scenario: 異常中の車両が、異常以外の状態を送信したら、異常中を解く
      # 問い: 車両が ERROR 以外を送ってきたら、backend が覚えている異常の原因も忘れて、その状態にしている。解除の操作が要る緊急停止（ラッチ）でも同じになるが、これでよいか（車両側がラッチ中は ERROR を送り続ける前提）
      Given 車両Aは異常中（自己位置の喪失）である
      When 車両Aから telemetry（status RUNNING）が届く
      Then 車両Aの状態は走行中になり、backend は車両Aの異常の原因を忘れる

    @FLEET-004 @未確認
    Scenario: 車両が ERROR を送信したら、異常中にする
      Given 車両Aは走行中である
      When 車両Aから telemetry（status ERROR）が届く
      Then 車両Aの状態は異常中になる

    @FLEET-005 @未確認
    Scenario: オフラインの車両から、状態なしの telemetry が届いたら、待機中に戻す
      Given 車両Aはオフラインである
      When 車両Aから telemetry（status なし。ラズパイの分）が届く
      Then 車両Aの状態は待機中になる
      And 車両Aのログに INFO「通信が戻ったため、オンラインに戻しました」が残る

    @FLEET-006 @未確認
    Scenario: オフライン以外の車両から、状態なしの telemetry が届いても、状態は変えない
      Given 車両Aは走行中である
      When 車両Aから telemetry（status なし、電池 60%）が届く
      Then 車両Aの状態は走行中のままで、電池は 60% になる

  Rule: 登録済みの車両から緊急停止が届いたら、異常中にする

    @FLEET-010 @未確認
    Scenario: 車両が緊急停止を送信したら、異常中にする
      Given 車両Aは走行中である
      When 車両Aから緊急停止（reason「前方障害物で15秒停止中」、code BLOCKED）が届く
      Then 車両Aの状態は異常中になる
      And 車両Aのログに ERROR「緊急停止: 前方障害物で15秒停止中」が残る
      And backend は車両Aの異常の原因（BLOCKED）を覚える

    @FLEET-011 @未確認
    Scenario: 未登録の車両から緊急停止が届いても、記録しない
      Given 車両「AGV-05」は未登録である
      When AGV-05 から緊急停止が届く
      Then AGV-05 は登録されず、ログも残らない（サーバーのログに警告だけ出す）

  Rule: PC1 との接続が切れるか、telemetry が5秒届かなければ、オフラインにする（異常中の車両は除く）

    @FLEET-020 @未確認
    Scenario Outline: PC1 との接続が切れたら、すぐにオフラインにする
      Given 車両Aは <状態> である
      When 車両Aについて online: false が届く
      Then 5秒を待たずに、車両Aの状態はオフラインになる
      And 車両Aのログに WARN「PC1 との接続が切れたため、オフラインにしました」が残る

      Examples:
        | 状態 |
        | 待機中 |
        | 走行中 |
        | 充電中 |

    @FLEET-022 @未確認
    Scenario Outline: telemetry が5秒届かなければ、オフラインにする
      Given 車両Aは <状態> である
      And 車両Aの最後の telemetry から 5000 ミリ秒より長くたっている
      When オフラインの見回り（1秒ごと）が走る
      Then 車両Aの状態はオフラインになる
      And 車両Aのログに WARN「通信が5秒以上届かないため、オフラインにしました」が残る

      Examples:
        | 状態 |
        | 待機中 |
        | 走行中 |
        | 充電中 |

    @FLEET-021 @未確認
    Scenario Outline: 異常中の車両は、通信が途切れてもオフラインにしない
      Given 車両Aは異常中である
      When <出来事>
      Then 車両Aの状態は異常中のままである（人が確かめて解除するまで残すため）

      Examples:
        | 出来事 |
        | 車両Aの telemetry が5秒届かない |
        | 車両Aについて online: false が届く |

  Rule: 異常中の車両の緊急状態は、管理者・オペレーターが解除できる

    @FLEET-030 @未確認
    Scenario: 異常中の車両の緊急状態を解除すると、車両を待機中に戻す
      Given 車両Aは異常中である
      And ログインしているのはオペレーターである
      When オペレーターが車両Aの緊急状態を解除する
      Then 車両Aに CLEAR_EMERGENCY の命令が送られる
      And やりかけの移動がある、またはあるか分からないときは、その前に PAUSE の命令が送られる（解除したとたんに走り出さないように）
      And 車両Aの状態は待機中になる
      And 車両Aのログに INFO「緊急状態を解除しました（…操作: オペレーターの名前）」が残る

    @FLEET-031 @未確認
    Scenario: 異常中でない車両は、解除できない
      Given 車両Aは待機中である
      When オペレーターが車両Aの緊急状態を解除する
      Then 「この車両は緊急状態ではありません」が返り、何も変わらない

    @FLEET-035 @未確認
    Scenario: 閲覧者は解除できない
      Given ログインしているのは閲覧者である
      When 車両Aの緊急状態を解除しようとする
      Then 「閲覧のみの権限では解除できません」が返る

    @FLEET-034 @未確認
    Scenario: 未登録の車両は解除できない
      When オペレーターが、存在しない車両の緊急状態を解除する
      Then 「車両が見つかりません」が返る

  Rule: Web から緊急停止を押したら、車両に命令を送る。車両の状態は、車両から異常が届くまで変えない

    @FLEET-032 @未確認
    Scenario: Web から緊急停止を押しても、車両の状態はすぐには変えない
      Given 車両Aは走行中である
      When だれか（閲覧者でもよい）が車両Aの緊急停止を押す
      Then 車両Aに EMERGENCY_STOP の命令が送られ、手動操縦中なら止める
      And 車両Aのログに ERROR「Webから緊急停止を指示しました（操作: 押した人の名前）」が残る
      And 車両Aの状態は走行中のままで、車両から異常の知らせが届いたときに異常中になる
      And backend は「Web から緊急停止した」ことを覚え、解除するまで自動割り当てに使わない

    @FLEET-033 @未確認
    Scenario: 未登録の車両には、緊急停止を送れない
      When 存在しない車両の緊急停止を押す
      Then 「車両が見つかりません」が返る

  Rule: 車両は管理者が登録する。登録したばかりの車両はオフラインにする

    @FLEET-040 @未確認
    Scenario: 管理者が車両を登録すると、オフラインで登録される
      Given ログインしているのは管理者である
      When 管理者が車両「AGV-05」（表示名「5号機」）を登録する
      Then AGV-05 が登録され、状態はオフラインになる（まだ一度も通信していないため）

    @FLEET-041 @未確認
    Scenario: 登録済みの車両 ID は、もう一度登録できない
      Given 車両「AGV-01」は登録済みである
      When 管理者が車両「AGV-01」を登録する
      Then 409 で「その車両IDはすでに登録されています」が返る
