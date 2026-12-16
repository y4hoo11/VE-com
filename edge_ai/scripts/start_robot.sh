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

$COMPOSE up -d --build
echo
if [ "$MEASURE" = "true" ]; then
  echo "測るときの設定で起動しました（走りながらの自動補正を止めてある）。測り終わったら: bash edge_ai/scripts/start_robot.sh"
else
  echo "起動しました。ログ: bash edge_ai/scripts/start_robot.sh logs"
fi
