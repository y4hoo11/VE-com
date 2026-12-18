---
name: marker-measure
description: VE-con の実機（TT-02）の速さと曲がり方を ArUco マーカーで測り、その車の設定（vehicles/<車両 ID>/robot.yaml）・nav2_params.yaml に書く値を出す（marker_check）。「実機を測って」「速さ・舵角を実機に合わせて」「marker_check を動かして」と言われたときに使う。
---

# 実機の速さと曲がり方を測る（marker_check）

道具の中身とやり方は `edge_ai/ros2_ws/src/agv_vision/agv_vision/marker_check.py` の先頭にある。ここには、Claude が PC1（この Windows の PC）から動かす手順だけを書く。

## どの車の設定に書くか

設定は車ごとにある（#203）。測った値は、全部の車で共有する `robot.yaml` ではなく、その車のフォルダに書く。

- `edge_ai/ros2_ws/src/agv_main/config/vehicles/<車両 ID>/robot.yaml`：速さの換算（`speed_model`）、いっぱいの舵角（`vehicle.max_steer_deg`）、カメラの付け位置（`camera_mount`）
- `edge_ai/ros2_ws/src/agv_main/config/vehicles/<車両 ID>/camera_calib.yaml`：カメラのレンズの値。無ければ共通の `config/camera_calib.yaml` を使っている

始める前に、測る車の車両 ID（`AGV-01` など。ラズパイの `edge_ai/docker/.env` の `AGV_ID`）を人間に聞く。その車のフォルダが無ければ、`vehicles/AGV-01/` をコピーして作る（値は測って書き換える）。
下の `run_marker_check.sh` は、`docker exec -e VEHICLE=<車両 ID> ve_con_ros2 bash ...` のように車を渡して動かす（渡さなければ `AGV-01`）。

## 人間と Claude の分け方

- 人間：マーカーを貼る、車を置く・向きを直す、ラズパイと車の電源を入れる、電池を替える
- Claude：起動、様子を見る（`look`）、カメラの距離を確かめる、1 回ずつ走らせる、まとめる、値を書いて確かめる、値を書く PR を出す
- **車を走らせる前に、毎回人間に「置いた。周りに人も物も無い」と言ってもらう。** 言われる前に `straight`・`turn` を動かさない（実機が動く）

## 準備（初めてのときだけ。人間がやる）

1. ラズパイに、パスワードなしで入れるようにする（PowerShell で 1 回。パスワードを聞かれる）:
   `type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh pi@agv-pi.local "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"`
   Claude は `ssh -o BatchMode=yes pi@agv-pi.local true` で確かめる。入れなければ、名前の代わりに IP を人間に聞く
2. マーカー 0 番（一辺 25cm）を印刷し、壁に貼る（下辺を床から 5cm）。マーカーの前 3.5m・左右 1.5m を空ける
3. 車の電池を満充電にする（電池が減ると遅くなる。記録に電圧が残る）

## 起動（Claude）

Bash（Git Bash）から `docker exec` するときは、先に `export MSYS_NO_PATHCONV=1` する（しないと `/workspace/...` が `C:/Program Files/Git/workspace/...` に化ける）。PowerShell なら要らない。

1. `docker info` が失敗したら Docker Desktop を起動して待つ（`Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"`）
2. `docker compose -f docker-compose.yml -f edge_ai/docker/docker-compose.pc1-zenoh.yml up -d ros2_dev zenoh`。**`run_pc1.sh`（Nav2）は動かさない**（cmd_vel がぶつかる。`look` が見つけて止める）
3. ラズパイを測るときの設定で起動し直す（走りながらの自動補正を止める）:
   `ssh pi@agv-pi.local "cd ~/VE-con && git fetch && git checkout main && git pull && bash edge_ai/scripts/start_robot.sh measure"`
4. `docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh build`
5. `docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh look` で、ESP32 がつながり、自動補正が「止めてある」ことを確かめる
6. 人間に、Web に出る電池の残りを書き留めてもらう。走っている間は、1 人が Web の緊急停止を押せるようにしておいてもらう

## カメラの距離を確かめる（測る前に 1 回）

距離のずれは、そのまま速さのずれになる。

1. 人間に、巻き尺でカメラのレンズからマーカーまで 2.00m の所に、まっすぐ向けて車を置いてもらう
2. `look` を流し、「マーカー: ○m」を読む（レンズからの距離）。3.00m でも同じことをする
3. 2 つとも、ずれが 2% 以内なら次へ進む
4. 2% を超えたら、その車の `vehicles/<車両 ID>/camera_calib.yaml`（無ければ共通の `config/camera_calib.yaml` をコピーして作る）の 768（2 か所）を「768 × 本当の距離 ÷ 道具の距離」（2 つの平均）に直し、`build` して、もう一度 1 から確かめる。直した値は、値を書く PR に入れる

## 測る（Claude。1 回ずつ）

順番（それぞれ 2 回。2 回の差が大きければもう 1 回）:
`straight 0.10` → `straight 0.13` → `straight 0.16` → `turn 1.0` → `turn -1.0` → `turn 0.6`

1 回ごとに:
1. 人間に置き方を伝える。まっすぐ：マーカーの正面 2.7〜3.5m に、まっすぐ向ける。左に曲がる（`turn` が +）：マーカーまで 1.8〜3.0m、車をマーカーより 10° ほど右に向ける。右はその逆
2. `look` を流し、「走れない」の理由があれば人間に伝えて直してもらう
3. 人間が「置いた。周りに何も無い」と言ったら、`run_marker_check.sh straight 0.13` などを流す（40 秒で必ず終わる）
4. 終わりの値を見る：0 測れた／1 測れなかった（置き直して、もう一度）／2 走らなかった（理由を直す）／3 動かなかった

すぐ止めて人間に相談するとき:
- 3（動かなかった）：そのスロットルは二度と使わない。モーターが焼けるおそれがある。`min_throttle`（0.087）を上げるかを相談する
- 「ハンドルと逆に曲がった」：曲がる回を止める（ESP32 の steer_invert を人間が確かめる）
- 安全ガードが ESTOP・ESP32 がつながらない・同じ回が 3 回続けて測れない

道具は、0.087 より弱いスロットルと、`marker_check.max_throttle`（0.20）より強いスロットルでは走らない。引数で回り道をしない。

## まとめと後片付け

1. `run_marker_check.sh report` で、その日の回をまとめた、おすすめの値が出る。記録は `edge_ai/ros2_ws/marker_runs/<日付>/`（Git には入らない）。ROS なしで出し直すとき：`cd edge_ai/ros2_ws/src/agv_vision && python -m agv_vision.marker_report ../../marker_runs/<日付>`
2. 値を書くブランチを main から作り、その車の `vehicles/<車両 ID>/robot.yaml` の `speed_model`・`vehicle.max_steer_deg` と `nav2_params.yaml` を直す（共通の `robot.yaml` には書かない）。`marker_check.py` の `nav2_*`（今の Nav2 の値）もそろえる。push して、ラズパイもそのブランチで `start_robot.sh measure` で起動し直す（ラズパイと PC1 の設定ファイルを同じにする）。PC1 は `build` し直す
3. 合っているかを確かめる：`straight 0.13` と `turn 1.0` を 1 回ずつ走らせ（置き方と「置いた」の合図は測るときと同じ）、1 回ごとの結果で、次の 2 つがどちらも 5% 以内なら合格
   - まっすぐ：「本当の速さ」と「今の換算」の差
   - 左いっぱい：「回る速さ」と「今の換算」の差

   外れたら人間に相談する（置き直して測り直すか、値を見直すか）
4. ラズパイをふだんの設定に戻す：`ssh pi@agv-pi.local "cd ~/VE-con && bash edge_ai/scripts/start_robot.sh"`（自動補正が戻る）
5. シミュレーターと実機で、同じ地図・同じ地点の間を Nav2 で走らせ、着くまでの時間を比べる。差が 10% 以内なら、近くなったとみなす。実機の Nav2 は人間と相談してから動かす
6. 値を書く PR を出す（pr-writing）。確かめたことに、測った回の表（スロットル→速さ、ハンドル→舵角、電池の電圧）、カメラの距離のずれ、3 と 5 の結果を書く
7. 人間に決めてもらうこと：巡航が 0.50 m/s を超えたとき（Web の「最高速度」の範囲）、`min_speed` が変わったときの REMOTE-031 のコメント、`min_throttle` で動かなかったとき

5% と 10% は決めた値ではなく目安。実走のあとに相談して決め直してよい。
