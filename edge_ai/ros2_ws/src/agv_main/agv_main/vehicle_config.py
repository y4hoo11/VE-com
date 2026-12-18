"""車ごとの設定ファイルの場所を決める（#203）。ROS に依存しない。

共通の設定 config/robot.yaml の上に、その車の config/vehicles/<車両 ID>/robot.yaml を重ねて読む。
カメラのレンズの値は、その車のフォルダに camera_calib.yaml があればそれを、無ければ共通の config/camera_calib.yaml を使う。

    config/
      robot.yaml                 … 全部の車で同じ値
      camera_calib.yaml          … カメラのレンズの値（車のフォルダに無いときに使う）
      vehicles/
        AGV-01/
          robot.yaml             … 1号機だけの値（速さの換算・いっぱいの舵角・カメラの付け位置）
          camera_calib.yaml      … （あれば）1号機だけのレンズの値
"""
from __future__ import annotations

import os
from dataclasses import dataclass

# 車ごとに違うので、vehicles/<車両 ID>/robot.yaml に置く値（共通の robot.yaml には書かない）
PER_VEHICLE_KEYS = ("speed_model", "vehicle.max_steer_deg", "camera_mount")


@dataclass(frozen=True)
class VehicleFiles:
    vehicle_id: str
    robot_yaml: str | None      # その車の robot.yaml（無ければ None）
    camera_calib: str           # 使うカメラのレンズの値のファイル

    @property
    def found(self) -> bool:
        return self.robot_yaml is not None


def vehicle_files(config_dir: str, vehicle_id: str) -> VehicleFiles:
    """config_dir（agv_main の config）の中で、車両 vehicle_id の設定ファイルを探す"""
    vdir = os.path.join(config_dir, "vehicles", vehicle_id) if vehicle_id else ""
    robot = os.path.join(vdir, "robot.yaml") if vdir else ""
    calib = os.path.join(vdir, "camera_calib.yaml") if vdir else ""
    return VehicleFiles(
        vehicle_id=vehicle_id,
        robot_yaml=robot if robot and os.path.isfile(robot) else None,
        camera_calib=calib if calib and os.path.isfile(calib) else os.path.join(config_dir, "camera_calib.yaml"),
    )


def ros_params(data: dict) -> dict:
    """ROS のパラメータファイルの中身から、/** の ros__parameters を取り出す"""
    for key in ("/**", "**"):
        if key in (data or {}):
            return data[key].get("ros__parameters", {}) or {}
    return {}


def has_key(params: dict, dotted: str) -> bool:
    """params に "a.b" のような名前の値があるか"""
    node = params
    for part in dotted.split("."):
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    return True
