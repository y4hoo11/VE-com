#!/bin/bash
# =====================================================================
#  ラズパイ（車両）で実行する: ROS 2 のコンテナと Zenoh ブリッジを起動する
#
#    cd ~/VE-con
#    bash edge_ai/scripts/start_robot.sh          # 起動（2回目以降も同じ）
#    bash edge_ai/scripts/start_robot.sh logs     # ログを見る（Ctrl+C で抜ける。車は止まらない）
#    bash edge_ai/scripts/start_robot.sh stop     # 止める
#    bash edge_ai/scripts/start_robot.sh measure  # 実機を測るとき（走りながらの自動補正を止めて起動し直す。
#                                                 #   測り終わったら、引数なしでもう一度起動すると元に戻る）
#    NO_BUILD=1 bash edge_ai/scripts/start_robot.sh  # イメージを作り直さずに起動する（2026-12-18 から）
#                                                 #   PC1 で作って送ったイメージを使うとき（send_robot_image.sh がこれを使う）
#
#  初めてのとき: edge_ai/README.md の「ラズパイの準備」を先にやる
# =====================================================================
set -e
cd "$(dirname "$0")/.."            # edge_ai/
COMPOSE="docker compose -f docker/docker-compose.robot.yml"

case "${1:-start}" in
  stop)
    $COMPOSE down
    exit 0 ;;
  logs)
    exec $COMPOSE logs -f --tail 100 ;;
  measure)
    export MEASURE=true ;;
  start)
    export MEASURE=false ;;
esac

if [ ! -f docker/.env ]; then
  echo "edge_ai/docker/.env がありません。次のコマンドで作って PC1_IP を書いてください:"
  echo "  cp edge_ai/docker/robot.env.example edge_ai/docker/.env && nano edge_ai/docker/.env"
  exit 1
fi

# カメラの確認（robot.yaml の camera.source を見る）
CAM_SRC=$(grep -E '^\s*source:' ros2_ws/src/agv_main/config/robot.yaml | head -1 | sed -E 's/.*source:\s*"?([a-z0-9]+)"?.*/\1/')
if [ "$CAM_SRC" = "opencv" ] || [ "$CAM_SRC" = "usb" ]; then
  if ! ls /dev/v4l/by-id/usb-*-video-index0 >/dev/null 2>&1; then
    echo "※ USB カメラが見つかりません（挿さっているか確認。カメラなしでも他は動きます）"
  fi
elif ! curl -s -m 2 -o /dev/null http://127.0.0.1:8090/stream.mjpg 2>/dev/null; then
  echo "※ Pi Camera の配信 (http://127.0.0.1:8090) が見つかりません。カメラを使うなら:"
  echo "    sudo systemctl start pi-camera-relay   （設定方法は edge_ai/README.md）"
fi

# ---- コアファイル（プログラムが落ちたときに残るファイル）がたまっていないか（2026-12-18 から）----
# 2026-12-17、rplidar_node が落ちるたびに ros2_ws の直下に core.<番号> ができ、2063 個・5.7 GB たまった（issue #215）。
# 今は docker-compose.robot.yml で作らないようにしてあるが、前にできた分は残るので知らせる（自動では消さない）。
CORE_FILES=$(find ros2_ws -maxdepth 1 -type f -regex 'ros2_ws/core\(\.[0-9]+\)?' 2>/dev/null || true)
CORE_NAMED=$(echo -n "$CORE_FILES" | grep -c . || true)
if [ -n "$CORE_FILES" ] && command -v file >/dev/null 2>&1; then
  # 名前が core でも、中身がコアファイルでないものは数えない。
  # コンテナが作ったコアファイルは root だけが読める（0600）ので、file は中身を見られない。読めないものはコアファイルとして数える
  CORE_FILES=$(echo "$CORE_FILES" | while read -r f; do
    if [ ! -r "$f" ] || file "$f" | grep -qi 'core file'; then echo "$f"; fi
  done)
fi
if [ -n "$CORE_FILES" ]; then
  CORE_N=$(echo "$CORE_FILES" | wc -l)
  CORE_SIZE=$(echo "$CORE_FILES" | xargs du -ch | tail -1 | cut -f1)
  echo "※ edge_ai/ros2_ws にコアファイル（プログラムが落ちたときに残るファイル）が ${CORE_N} 個（${CORE_SIZE}）あります。"
  echo "  調べるのに使わないなら、ディスクがいっぱいになる前に消してください（コンテナが作ったので sudo が要る）:"
  echo "    sudo find $(pwd)/ros2_ws -maxdepth 1 -type f -regex '.*/ros2_ws/core\(\.[0-9]+\)?' -delete"
  if [ "$CORE_NAMED" -gt "$CORE_N" ]; then
    echo "  ※ 名前は core でも、中身がコアファイルでないものが $((CORE_NAMED - CORE_N)) 個あります。上のコマンドはそれも消すので、"
    echo "    先に -delete を -print に変えて実行し、消してよいものだけか確かめてください"
  fi
fi

if [ "${NO_BUILD:-0}" = "1" ]; then
  # ---- 作り直さずに起動する（PC1 で作って送ったイメージを使う。2026-12-18 から）----
  if ! docker image inspect docker-robot:latest >/dev/null 2>&1; then
    echo "イメージ docker-robot:latest がありません。PC1 で作って送るか（edge_ai/scripts/send_robot_image.sh）、"
    echo "NO_BUILD=1 を付けずに実行して、このラズパイで作ってください"
    exit 1
  fi
  echo "イメージを作り直さずに起動します（$(docker image inspect -f '{{.Created}}' docker-robot:latest | cut -c1-16) に作ったもの）"
  $COMPOSE up -d
else
  if ! $COMPOSE up -d --build; then
    echo
    echo "起動できませんでした。上に registry-1.docker.io や server misbehaving と出ているときは、"
    echo "このラズパイから Docker Hub につながっていません（2026-12-17 にあった。issue #215）。"
    echo "PC1 でイメージを作って送れば動く（PC1 の Git Bash で実行）:"
    echo "  bash edge_ai/scripts/send_robot_image.sh"
    exit 1
  fi
fi
echo
if [ "$MEASURE" = "true" ]; then
  echo "測るときの設定で起動しました（走りながらの自動補正を止めてある）。測り終わったら: bash edge_ai/scripts/start_robot.sh"
else
  echo "起動しました。ログ: bash edge_ai/scripts/start_robot.sh logs"
fi
