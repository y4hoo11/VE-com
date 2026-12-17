#!/bin/bash
# =====================================================================
#  PC1（ve_con_ros2 コンテナの中）で実行: marker_check（ArUco マーカーで実機の速さと曲がり方を測る）を動かす
#
#    docker exec -it ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh             # 聞きながら全部測る
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh look            # 今の様子（走らない）
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh straight 0.13   # まっすぐを 1 回
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh turn -1.0       # 曲がるを 1 回（右いっぱい）
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh brake 0.10      # ブレーキを 1 回（止まるまでの遅れ・減速を測る）
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh report          # 今日の回をまとめる
#    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh build           # 初めてのとき・入口を足したとき
#
#  1 回だけ測るときは 40 秒で必ず終わる（止める指令を送ってから終わる）。やり方は agv_vision/marker_check.py の先頭
# =====================================================================
set -e
source /opt/ros/humble/setup.bash
ip link set lo multicast on 2>/dev/null || true      # run_pc1.sh と同じ（NET_ADMIN が無ければ何もしない）
cd /workspace/ros2_ws
if [ "$1" = "build" ] || [ ! -f install/agv_vision/lib/agv_vision/marker_check ]; then
  colcon build --symlink-install --packages-select agv_main agv_vision
  [ "$1" = "build" ] && exit 0
fi
source install/setup.bash
PARAMS=(--ros-args --params-file src/agv_main/config/robot.yaml --params-file src/agv_vision/config/vision.yaml)
export PYTHONUNBUFFERED=1
if [ $# -eq 0 ]; then
  exec ros2 run agv_vision marker_check "${PARAMS[@]}"
fi
exec timeout -s INT -k 5 40 ros2 run agv_vision marker_check "$@" "${PARAMS[@]}"
