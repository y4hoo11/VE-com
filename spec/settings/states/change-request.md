# 設定の変更の申請の状態遷移表

今のコード（2026-12-03 の main）から AI が書き出したもの。**まだ人間が仕分けていない。** ただし、変更待ちの申請を不承認にする・取り下げる行は、2026-12-04 に人間が決め、2026-12-08 に実装した

- マスの書き方は spec/README.md の 5章。`[ID]` はシナリオ（`spec/settings/change-requests.feature`）
- 「必要な承認」は、危険度 L1・L2 は申請者以外の管理者1人、L3 は申請者以外の管理者2人
- 状態とコードの名前の対応：承認待ち＝`PENDING`、変更待ち＝`APPROVED`、不承認＝`REJECTED`、取り下げ済み＝`WITHDRAWN`、変更済み＝`APPLIED`（`packages/domain/src/settings/approvals.ts` の `ChangeRequestStatus`）

## 出来事

| 出来事 | 中身 | 今のコードの場所 |
|---|---|---|
| 申請する | 管理者・オペレーターが、項目・希望する値・理由など（L2 からは効果、L3 は安全のルール案と誓約も）を付けて申請する（`POST /api/change-requests`） | `backend/src/settings/application/submitChangeRequest.ts`・domain の `decideSubmit` |
| 承認する（まだ足りない） | 申請者以外の管理者が承認し、必要な承認にまだ足りない（`POST /api/change-requests/:id/review` の `decision: APPROVE`） | `backend/src/settings/application/reviewChangeRequest.ts`・domain の `decideReview` |
| 承認する（そろう） | 申請者以外の管理者が承認し、必要な承認がそろう | 同上 |
| 不承認にする | 申請者以外の管理者が、理由を付けて不承認にする（`decision: REJECT`・`comment`） | 同上 |
| 取り下げる | 申請者が取り下げる（`POST /api/change-requests/:id/withdraw`） | `backend/src/settings/application/withdrawChangeRequest.ts`・domain の `decideWithdraw` |
| 反映する | 承認した管理者が、サイン（自分のパスワードを入れ直すこと）を付けて設定を変える（`POST /api/change-requests/:id/apply`）。直前に値をもう一度確かめる | `backend/src/settings/application/applyChangeRequest.ts`・domain の `decideApply` |

## 表

| 申請 | 申請する | 承認する（まだ足りない） | 承認する（そろう） | 不承認にする | 取り下げる | 反映する |
|---|---|---|---|---|---|---|
| まだ無い | →承認待ち [SETTINGS-001] / 拒否 [SETTINGS-002] | 起きないはず | 起きないはず | 起きないはず | 起きないはず | 起きないはず |
| 承認待ち | 起きないはず | 承認待ち [SETTINGS-011] | →変更待ち [SETTINGS-010] | →不承認 [SETTINGS-012] / 拒否 [SETTINGS-072] | →取り下げ済み [SETTINGS-020] | 拒否 [SETTINGS-031] |
| 変更待ち | 起きないはず | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | →不承認 [SETTINGS-111] | →取り下げ済み [SETTINGS-110] | →変更済み [SETTINGS-030] / 拒否 [SETTINGS-070] |
| 不承認 | 起きないはず | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-021] | 拒否 [SETTINGS-031] |
| 取り下げ済み | 起きないはず | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-021] | 拒否 [SETTINGS-031] |
| 変更済み | 起きないはず | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-014] | 拒否 [SETTINGS-021] | 拒否 [SETTINGS-073] |

## 表に書けないこと

- だれが操作できるか（自分の申請は審査できない、1人1回まで（変更待ちになったあとは、承認した人も不承認にできる [SETTINGS-111]）、反映できるのは承認した管理者だけ・サインは自分のパスワード（入れ直したパスワードは残さない）、取り下げられるのは申請者だけ）は、状態ではなく人で決まる [SETTINGS-013] [SETTINGS-015] [SETTINGS-032] [SETTINGS-022]。閲覧者は申請できず、オペレーターは審査できない [SETTINGS-004] [SETTINGS-016]
- 同じ項目に、処理中（承認待ち・変更待ち）の申請があれば、新しい申請を断る [SETTINGS-003]
- 2つの操作がほぼ同時に来ても、どちらかを先に処理したのと同じ結果にする（同じ項目の申請・直接の変更は1つずつ、1つの申請への承認・不承認・取り下げ・反映も1つずつ処理する）。取り下げた申請の値を設定に入れず、反映は1回だけ [SETTINGS-080] [SETTINGS-081] [SETTINGS-087] [SETTINGS-088] [SETTINGS-089] [SETTINGS-101] [SETTINGS-112]
- 「立入禁止エリアの追加・削除」は、エリアを足すのは L2、消すのは L3 として、要る承認と直接の変更を決める [SETTINGS-113] [SETTINGS-114]
- 危険度 L3 の申請は、誓約した日時と、同意した誓約の文を残す [SETTINGS-071]
- 申請した人を除いた管理者が、要る承認の数より少なければ、申請を断る（だれも承認できない申請を作らない） [SETTINGS-078] [SETTINGS-079]
- 同じ項目の申請が終わった（不承認・取り下げ済み・変更済み）あとは、新しい申請を受け付ける [SETTINGS-083]
- 申請の理由・効果・安全のルール案、不承認の理由、承認に添える言葉は、前後の空白を除いて 500 文字まで。承認は、添える言葉が空でもよい [SETTINGS-094] [SETTINGS-095] [SETTINGS-096] [SETTINGS-093]
- 申請者の役割が閲覧者に変わったら、その人は取り下げられない（片付けるのは管理者の不承認） [SETTINGS-085]
- 取り下げたら、取り下げた日時を残す [SETTINGS-020] [SETTINGS-110]
- 申請が来たら、申請した人を除く管理者に知らせる。変更待ちになったら、承認した管理者に知らせる [SETTINGS-076] [SETTINGS-086]
- 管理者の対応を待つ申請（審査を待つ承認待ちと、反映を待つ変更待ち）の件数は、利用者で数える（名前は変えられるため） [SETTINGS-077] [SETTINGS-097]
- 不承認になったら申請者に、反映されたら（直接の変更も）変えた人を除く全員に、お知らせを残す。ログインしていなかった人には次のログインで示し、読んだら・30 日たったら示さない [SETTINGS-091] [SETTINGS-092] [SETTINGS-115] [SETTINGS-050] [SETTINGS-116] [SETTINGS-117]
- 申請の一覧で、だれが何を見られるか。処理中の申請を古い順に先に、終わった申請と直接の変更を新しい順にあとに並べる [SETTINGS-040] [SETTINGS-074] [SETTINGS-102]
- ほかの人の処理中の申請は、自分の申請でなくても、項目・状態・申請者だけを全員に示す [SETTINGS-082]
- 自分の申請かどうかは利用者で決める（名前は変えられるため） [SETTINGS-099]
- 閲覧者は申請を始められないが、今の設定の値は見られる [SETTINGS-084]
- 承認待ちの申請には、要る承認の数のうち何人が承認したかを示す [SETTINGS-090]
- 取り下げる前に、申請者に確かめを求める [SETTINGS-098]
- 今の設定の値には、項目ごとに、最後に変えた人と変えた日時を示す [SETTINGS-100]
- 申請を通さずに変える「直接の変更」は、変更済みの申請として記録だけを作る（承認待ちを通らない） [SETTINGS-050] [SETTINGS-051] [SETTINGS-075]
