"""運行管理システムから届く走行の設定（MQTT の agv/config/driving。SETTINGS-064・108）を読む。ROS に依存しない。

    {"max_speed": 0.30, "obstacle_distance": 0.60}
      max_speed          最高速度 [m/s]。自律走行（Nav2）でこれを超えない。手動操縦には効かせない
      obstacle_distance  障害物検知で減速・停止を始める距離 [m]。安全ガード（safety.py）の止まる距離にする

形が違う・範囲の外の値は使わない（車両は今の値のまま走る）。範囲は、運行管理システムの設定項目
（packages/domain の settingItems.ts）と同じ。

使う所:
  mqtt_bridge（PC1）   … 受け取って、ROS のトピック agv/driving_config（ラッチ）に流す
  speed_limit（PC1）   … Nav2 の速さの上限（nav2_velocity_limits）を書き換える
  robot_node_base（ラズパイ・シミュレーター）… 安全ガードの止まる距離・減速を始める距離を入れ替える
"""
from __future__ import annotations

import math
from dataclasses import dataclass

MAX_SPEED_RANGE = (0.12, 0.50)    # 最高速度 [m/s]
OBSTACLE_RANGE = (0.2, 2.0)       # 障害物検知で減速・停止を始める距離 [m]


@dataclass(frozen=True)
class DrivingLimits:
    max_speed: float
    obstacle_distance: float


def _in_range(v, lo: float, hi: float) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) and lo <= f <= hi else None


def parse_driving_limits(payload) -> DrivingLimits | None:
    """届いた JSON（dict）を読む。どちらかが無い・数でない・範囲の外なら None（どちらも使わない）"""
    if not isinstance(payload, dict):
        return None
    speed = _in_range(payload.get("max_speed"), *MAX_SPEED_RANGE)
    obstacle = _in_range(payload.get("obstacle_distance"), *OBSTACLE_RANGE)
    if speed is None or obstacle is None:
        return None
    return DrivingLimits(speed, obstacle)


def nav2_velocity_limits(max_speed: float, base_max: list[float], base_min: list[float]) -> tuple[list[float], list[float]]:
    """Nav2 の velocity_smoother の max_velocity・min_velocity（[前後, 横, 回転]）を、最高速度に合わせて作る。
    前へは max_speed まで。後ろへは、もとの上限（nav2_params.yaml の 0.3 m/s）と max_speed の遅い方まで。横と回転は変えない"""
    return ([max_speed, *base_max[1:]],
            [-min(abs(base_min[0]), max_speed), *base_min[1:]])
