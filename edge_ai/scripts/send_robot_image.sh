#!/bin/bash
# =====================================================================
#  send_robot_image.sh … 車両（ラズパイ）の Docker イメージを PC1 で作って、ラズパイへ送る
#  （PC1 の Git Bash で実行。2026-12-18 から）
#
#    cd /c/ve-con/VE-con
#    bash edge_ai/scripts/send_robot_image.sh                    # 作る → 送る → ラズパイで起動し直す
#    bash edge_ai/scripts/send_robot_image.sh pi@192.168.1.50    # 名前で見つからないとき（PI=... でもよい）
#    MODE=measure bash edge_ai/scripts/send_robot_image.sh       # 起動し直すとき measure で（実機を測るとき）
#    SKIP_BUILD=1 bash edge_ai/scripts/send_robot_image.sh       # 作り直さず、前に作ったファイルを送る（材料が変わっていても）
#    FORCE_BUILD=1 bash edge_ai/scripts/send_robot_image.sh      # 材料が同じでも作り直す
#    NO_START=1 bash edge_ai/scripts/send_robot_image.sh         # 送って読み込むだけ。起動し直さない
#
#  なぜ要るか:
#    ラズパイは Docker Hub（registry-1.docker.io）の名前が引けないことがある（2026-12-17、issue #215）。
#    そのときラズパイで start_robot.sh を実行してもイメージを作り直せず、古いイメージのまま動いてしまう。
#    PC1 で作って送れば、ラズパイから Docker Hub につながらなくてもよい。
#
#  やること:
#    1. PC1 で arm64（ラズパイ用）のイメージを作る（docker-compose.robot.yml と同じ Dockerfile・フォルダ）
#    2. ファイルを 50MB ずつに分けて scp で送る（Wi-Fi が切れても、もう一度実行すれば続きから送る。
#       材料の edge_ai/docker が前と同じなら、作り直さずに前のファイルを使うので、届いた分は送り直さない）
#    3. ラズパイで docker load して、start_robot.sh を「作り直さない」設定（NO_BUILD=1）で起動し直す
#
#  ※ ROS のプログラム（edge_ai/ros2_ws）はイメージに入っていない。ラズパイの git の中身がそのまま使われる。
#     なので、ラズパイでも git pull しておく（PC1 と commit がちがうと、このスクリプトが知らせる）。
# =====================================================================
set -u
set -o pipefail

PI="${1:-${PI:-pi@agv-pi.local}}"
PI_REPO="${PI_REPO:-VE-con}"                 # ラズパイのホームから見たリポジトリの場所
MODE="${MODE:-start}"                        # start / measure
IMAGE="docker-robot:latest"                  # compose が付ける名前（プロジェクト名 docker + サービス名 robot）
WORK_DIR="${WORK_DIR:-$HOME/ve-con-robot-image}"   # PC1 でファイルを置く場所（リポジトリの外。Docker の build に混ざらないように）
PI_DIR="ve-con-robot-image"                  # ラズパイのホームの下に置く場所
PART_SIZE="50M"
SSH_OPTS=(-o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)

cd "$(dirname "$0")/../.." || exit 1         # リポジトリのいちばん上
ROOT="$(pwd)"

step() { echo; echo "== $*"; }
ok()   { echo "  OK  $*"; }
ng()   { echo "  NG  $*"; }
info() { echo "      $*"; }
die()  { ng "$1"; shift; for l in "$@"; do info "$l"; done; exit 1; }
# -n: ssh に標準入力を読ませない（while read のループの中で、残りの行を ssh が読んでしまうため）
pi()   { ssh -n "${SSH_OPTS[@]}" "$PI" "$@"; }
# Windows の docker.exe に渡すパス。Git Bash の /c/Users/... は、「dest=」の後ろだと C:/Users/... に直されないため
to_win() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }

case "$MODE" in start|measure) ;; *) die "MODE は start か measure にしてください（今: $MODE）" ;; esac

# ---- 0. 準備の確認 ----
step "0. 準備の確認"
docker info >/dev/null 2>&1 || die "Docker Desktop が起動していません。起動してから、もう一度実行してください"
ok "Docker Desktop が動いています"
if ! docker buildx ls 2>/dev/null | grep -q "linux/arm64"; then
  die "Docker で arm64（ラズパイ用）のイメージが作れません" \
      "Docker Desktop を新しくするか、次を一度だけ実行してください:" \
      "  docker run --privileged --rm tonistiigi/binfmt --install arm64"
fi
ok "arm64（ラズパイ用）のイメージが作れます"

COMMIT="$(git rev-parse HEAD)"
DOCKER_TREE="$(git rev-parse HEAD:edge_ai/docker)"   # イメージの材料（edge_ai/docker）の中身を表す値
info "PC1 の commit: ${COMMIT:0:7}  （$(git log -1 --format=%s | cut -c1-60)）"
DIRTY=0
if [ -n "$(git status --porcelain -- edge_ai/docker)" ]; then
  DIRTY=1
  info "※ PC1 の edge_ai/docker に commit していない変更があります。それも入れたイメージになります:"
  git status --short -- edge_ai/docker | sed 's/^/        /'
fi

# 前に作ったファイルを使うか決める。使うときは、比べる commit・材料も、そのファイルを作ったときのものにする
mkdir -p "$WORK_DIR"
TAR="$WORK_DIR/robot-arm64.tar"
META="$TAR.meta"                             # 作ったときの commit と材料（edge_ai/docker）の値
meta() { sed -n "s/^$1=//p" "$META" 2>/dev/null; }
REUSE=0
if [ "${SKIP_BUILD:-0}" = "1" ]; then
  [ -f "$TAR" ] && [ -f "$META" ] || die "前に作ったファイルがありません: $TAR" "SKIP_BUILD=1 を外して実行してください"
  REUSE=1
elif [ "${FORCE_BUILD:-0}" != "1" ] && [ "$DIRTY" = "0" ] && [ -f "$TAR" ] && [ "$(meta TREE)" = "$DOCKER_TREE" ] && [ "$(meta DIRTY)" = "0" ]; then
  # 材料が同じなら作り直さない（作り直すとファイルが変わり、ラズパイに届いた分を最初から送り直すことになるため）
  REUSE=1
  info "前に作ったファイルと材料（edge_ai/docker）が同じなので、作り直さずに使います（作り直すなら FORCE_BUILD=1）"
fi
if [ "$REUSE" = "1" ]; then
  COMMIT="$(meta COMMIT)"
  DOCKER_TREE="$(meta TREE)"
  info "送るイメージを作ったときの commit: ${COMMIT:0:7}"
fi

# ラズパイの commit とくらべる（つながらなければ、送る前にもう一度確かめる）
check_pi_commit() {
  local pi_commit pi_tree
  pi_commit="$(pi "git -C ~/$PI_REPO rev-parse HEAD" 2>/dev/null)" || return 1
  pi_tree="$(pi "git -C ~/$PI_REPO rev-parse HEAD:edge_ai/docker" 2>/dev/null)" || return 1
  info "ラズパイの commit: ${pi_commit:0:7}"
  if [ "$pi_commit" = "$COMMIT" ]; then
    ok "PC1 とラズパイの commit が同じです"
  elif [ "$pi_tree" = "$DOCKER_TREE" ]; then
    ng "PC1 とラズパイの commit がちがいます（イメージの材料 edge_ai/docker は同じなので、イメージは合っています）"
    info "ROS のプログラムはラズパイの git の中身で動きます。合わせるなら、ラズパイで:"
    info "  cd ~/$PI_REPO && git pull"
  else
    ng "PC1 とラズパイの commit がちがい、イメージの材料（edge_ai/docker）もちがいます"
    info "このまま送ると、ラズパイの git の中身と合わないイメージで動きます。先にどちらかを合わせてください:"
    info "  ラズパイで: cd ~/$PI_REPO && git pull     （PC1 と同じ commit にする）"
    info "  PC1 で:     git checkout ${pi_commit:0:7}  （ラズパイと同じ commit にしてから実行し直す）"
    info "それでも送るときは FORCE=1 を付けて実行する"
    [ "${FORCE:-0}" = "1" ] || exit 1
  fi
  return 0
}

if pi true 2>/dev/null; then
  ok "ラズパイ（$PI）に ssh でつながります"
  check_pi_commit || info "※ ラズパイの git を見られませんでした（~/$PI_REPO があるか確認）"
  PI_CHECKED=1
else
  info "※ 今はラズパイ（$PI）につながりません。イメージを作ってから、もう一度確かめます"
  PI_CHECKED=0
fi

# ---- 1. イメージを作る ----
step "1. arm64 のイメージを作る（$IMAGE）"
if [ "$REUSE" = "1" ]; then
  info "作り直さず、前に作ったファイルを使います（$(date -r "$TAR" '+%Y-%m-%d %H:%M') に作ったもの）"
else
  info "初めては数十分かかることがあります（PC1 で arm64 をまねて動かすため遅い）。2回目からは変わったところだけ作り直すので速い"
  info "ROS の土台（ros:humble-ros-base）は PC1 が Docker Hub から取ります"
  START=$(date +%s)
  # docker-compose.robot.yml の build（context: edge_ai/docker, dockerfile: robot.Dockerfile）と同じにする
  if ! docker buildx build --platform linux/arm64 \
      -f edge_ai/docker/robot.Dockerfile \
      -t "$IMAGE" \
      --label "ve-con.commit=$COMMIT" \
      --label "ve-con.built-on=PC1 $(date '+%Y-%m-%d %H:%M')" \
      -o "type=docker,dest=$(to_win "$TAR.tmp")" \
      edge_ai/docker; then
    rm -f "$TAR.tmp"
    die "イメージを作れませんでした（上のエラーを見る）" \
        "registry-1.docker.io で止まったときは、Docker から外につながっていない。ブラウザで https://hub.docker.com が開くか確かめる" \
        "  ブラウザでは開けるのに失敗するときは、Docker Desktop の記録に「evaluating PAC file」が出ていないか見る:" \
        "    tail -20 \"\$LOCALAPPDATA/Docker/log/host/httpproxy.log\"" \
        "  出ていれば、Docker Desktop の Settings → Resources → Proxies で Manual を選び、欄は空のまま Apply する" \
        "  （届かないプロキシ設定ファイルを毎回読みに行き、待つ間に時間切れになる。2026-12-18 に PC1 であった。再起動では直らない）" \
        "apt-get で止まったときは、少し待ってから実行し直す（ほとんどはネットワークの一時的な失敗）"
  fi
  mv -f "$TAR.tmp" "$TAR"
  # DIRTY=1: commit していない変更を入れて作った。中身が TREE と合わないので、あとで使い回さない
  printf 'COMMIT=%s\nTREE=%s\nDIRTY=%s\n' "$COMMIT" "$DOCKER_TREE" "$DIRTY" > "$META"
  ok "作りました（$(( ($(date +%s) - START) / 60 )) 分）"
fi
SIZE_MB=$(( $(stat -c %s "$TAR") / 1024 / 1024 ))
SUM="$(sha256sum "$TAR" | cut -d' ' -f1)"
info "ファイル: $TAR（${SIZE_MB} MB）"

# 50MB ずつに分ける（送る途中で切れても、届いた分はもう送らない）
PART_DIR="$WORK_DIR/parts-${SUM:0:12}"
if [ ! -f "$PART_DIR/SHA256SUMS" ]; then
  rm -rf "$WORK_DIR"/parts-*
  mkdir -p "$PART_DIR"
  # 一覧（SHA256SUMS）は、分けて値を出し終えてから置く。途中で止まったときに、足りない一覧が残らないように
  if ! split -b "$PART_SIZE" -d -a 3 "$TAR" "$PART_DIR/part." \
     || ! (cd "$PART_DIR" && sha256sum part.* | sed "s/ \*/  /" > SHA256SUMS.tmp); then   # Git Bash は名前の前に * を付けるので取る
    rm -rf "$PART_DIR"
    die "ファイルを分けられませんでした（PC1 の空きを確かめる: $WORK_DIR）"
  fi
  mv -f "$PART_DIR/SHA256SUMS.tmp" "$PART_DIR/SHA256SUMS"
fi
NPARTS=$(wc -l < "$PART_DIR/SHA256SUMS")

# ---- 2. ラズパイへ送る ----
step "2. ラズパイ（$PI）へ送る（${SIZE_MB} MB を ${NPARTS} 個に分けて）"
pi true 2>/dev/null || die "ラズパイにつながりません（$PI）" \
  "ラズパイの電源と Wi-Fi を確かめる。名前で見つからないときは IP で: bash edge_ai/scripts/send_robot_image.sh pi@<ラズパイのIP>" \
  "作ったイメージは残してあるので、つながったら次で続きから送れる:" \
  "  SKIP_BUILD=1 bash edge_ai/scripts/send_robot_image.sh $PI"
if [ "$PI_CHECKED" = "0" ]; then
  check_pi_commit || info "※ ラズパイの git を見られませんでした（~/$PI_REPO があるか確認）"
fi

REMOTE="$PI_DIR/${SUM:0:12}"
# 前に送りかけた別のイメージの分は消す（空きを確かめる前に。消した分も空きに数えるため）。届いている分の値を調べる
pi "mkdir -p ~/$REMOTE && cd ~/$PI_DIR && for d in */; do [ \"\${d%/}\" = \"${SUM:0:12}\" ] || rm -rf -- \"\$d\"; done" \
  || die "ラズパイにフォルダを作れませんでした（~/$REMOTE）"
HAVE="$(pi "cd ~/$REMOTE && sha256sum part.* 2>/dev/null" | sed "s/ \*/  /" || true)"

# ラズパイの空きを確かめる。要るのは、まだ届いていない部品の分 + 読み込んだあとのイメージの分（ファイルのおよそ 2 倍）
REMAIN_B=0
while read -r sum name; do
  grep -q "^$sum  $name\$" <<< "$HAVE" || REMAIN_B=$(( REMAIN_B + $(stat -c %s "$PART_DIR/$name") ))
done < "$PART_DIR/SHA256SUMS"
NEED_MB=$(( REMAIN_B / 1024 / 1024 + SIZE_MB * 2 ))
FREE_MB=$(pi "df -Pm ~ | awk 'NR==2{print \$4}'" 2>/dev/null || echo 0)
info "ラズパイの空き: ${FREE_MB} MB（要るのは ${NEED_MB} MB ほど）"
if [ "$FREE_MB" -lt "$NEED_MB" ]; then
  ng "ラズパイの空きが足りないかもしれません"
  info "コアファイルがたまっていないか確かめる（edge_ai/README.md「コアファイル」）。古いイメージを消すなら、ラズパイで:"
  info "  docker image prune"
  [ "${FORCE:-0}" = "1" ] || exit 1
fi

i=0
while read -r sum name <&3; do   # 一覧は 3 番から読む（ループの中の ssh・scp が標準入力を読んでも、一覧が減らないように）
  i=$((i + 1))
  if grep -q "^$sum  $name\$" <<< "$HAVE"; then
    echo "  [$i/$NPARTS] $name はもう届いています"
    continue
  fi
  for try in 1 2 3 4 5; do
    echo "  [$i/$NPARTS] $name を送っています（$try 回目）"
    if scp -q "${SSH_OPTS[@]}" "$PART_DIR/$name" "$PI:$REMOTE/$name.tmp" \
       && pi "cd ~/$REMOTE && echo '$sum  $name.tmp' | sha256sum -c --quiet - && mv $name.tmp $name"; then
      break
    fi
    if [ "$try" = 5 ]; then
      die "$name を送れませんでした（Wi-Fi が不安定かもしれない）" \
          "届いた分は残っています。つながりを確かめてから、次で続きから送れる:" \
          "  SKIP_BUILD=1 bash edge_ai/scripts/send_robot_image.sh $PI"
    fi
    info "失敗しました。10 秒待ってやり直します"
    sleep 10
  done
done 3< "$PART_DIR/SHA256SUMS"
ok "全部届きました"

# ---- 3. ラズパイで読み込む ----
step "3. ラズパイで読み込む（docker load）"
if ! pi "cd ~/$REMOTE && cat \$(ls part.* | sort) | sha256sum | grep -q '^$SUM ' && cat \$(ls part.* | sort) | docker load"; then
  die "ラズパイで読み込めませんでした（上のエラーを見る）" \
      "届いたファイルが壊れているときは、ラズパイで rm -rf ~/$PI_DIR してから、もう一度実行する"
fi
pi "rm -rf ~/$REMOTE"
ok "読み込みました。ラズパイの $IMAGE が新しくなりました（送ったファイルはラズパイから消しました）"
info "古いイメージ（名前のないもの）はラズパイで docker image prune を実行すると消える"

# ---- 4. 起動し直す ----
if [ "${NO_START:-0}" = "1" ]; then
  step "4. 起動し直す（NO_START=1 なので、しません）"
  info "起動するときは、ラズパイで: cd ~/$PI_REPO && NO_BUILD=1 bash edge_ai/scripts/start_robot.sh $MODE"
  exit 0
fi
step "4. ラズパイの車両プログラムを起動し直す（作り直さない: NO_BUILD=1、$MODE）"
if ! pi "cd ~/$PI_REPO && NO_BUILD=1 bash edge_ai/scripts/start_robot.sh $MODE"; then
  die "起動できませんでした（上のエラーを見る）" \
      "ラズパイで: cd ~/$PI_REPO && NO_BUILD=1 bash edge_ai/scripts/start_robot.sh $MODE"
fi
RUNNING="$(pi "docker inspect -f '{{.Image}}' agv_robot" 2>/dev/null)"
LOADED="$(pi "docker image inspect -f '{{.Id}}' $IMAGE" 2>/dev/null)"
if [ -n "$RUNNING" ] && [ "$RUNNING" = "$LOADED" ]; then
  ok "送ったイメージで動いています（commit ${COMMIT:0:7}）"
else
  ng "動いているコンテナのイメージが、送ったものと同じか確かめられませんでした"
  info "ラズパイで: docker ps と bash edge_ai/scripts/start_robot.sh logs を見る"
fi
info "ログ: ssh $PI 'cd ~/$PI_REPO && bash edge_ai/scripts/start_robot.sh logs'"
info "PC1 に残したファイル（次に SKIP_BUILD=1 で使う。要らなければ消してよい）: $WORK_DIR"
