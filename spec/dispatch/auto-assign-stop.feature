# 今のコード（autoDispatchService.ts・autoDispatchPlan.ts）から AI が書き出した。人間はまだ仕分けていない
# auto-assign.feature の Background（自動割り当て ON・車両との通信網につながっている）が成り立たない場合なので、ファイルを分けた
@DISPATCH
Feature: 自動割り当てが止まる条件
  目的: 自動割り当てを止めたいときや、車両に命令を送れないときに、タスクを割り当てないようにする
  範囲外: 自動割り当てが動いているときの決まり（auto-assign.feature）
  状態遷移表: spec/dispatch/states/task.md

  Background:
    Given 設定「割り当てない電池残量」が 20%、「バッテリー警告」が 30% である
    And 使用する地図は demo_map で、地点「Dock-A」は (-3, -0.8)、「Dock-B」は (0, -4) にある

  Rule: 運行管理システムが車両との通信網につながっていないときは、どのタスクも割り当てない

    @DISPATCH-012 @ready
    Scenario: 運行管理システムが車両との通信網につながっていないときは、どのタスクも割り当てない
      Given 設定「自動割り当て」が ON である
      And 運行管理システムが車両との通信網につながっていない
      And 空いている車両Aがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは割り当て待ちのままで、待ちの理由は「車両との通信網につながっていないため待っています」になる

  Rule: 設定「自動割り当て」が ON のときだけ割り当てる

    @DISPATCH-013 @done
    Scenario: 設定「自動割り当て」が OFF なら割り当てない
      Given 設定「自動割り当て」が OFF である
      And 運行管理システムが車両との通信網につながっている
      And 空いている車両Aがいる
      When 出発地 Dock-A のタスクができる
      Then タスクは割り当て待ちのままで、待ちの理由は出ない

    @DISPATCH-014 @done
    Scenario: 設定「自動割り当て」を一度も保存していなければ、割り当てない
      Given 設定「自動割り当て」を一度も保存していない
      And 運行管理システムが車両との通信網につながっている
      And 空いている車両Aがいる
      When 自動割り当てが走る
      Then 自動割り当ては OFF として扱われ、何も割り当てない
