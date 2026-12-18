"""車ごとの設定ファイル（config/vehicles/<車両 ID>/。#203）のテスト（ROS はいらない）"""
import os
import tempfile
import unittest
from pathlib import Path

import yaml

from agv_main.vehicle_config import PER_VEHICLE_KEYS, has_key, ros_params, vehicle_files

CONFIG = Path(__file__).resolve().parents[1] / "config"


def _params(path: Path) -> dict:
    return ros_params(yaml.safe_load(path.read_text(encoding="utf-8")))


class VehicleFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        Path(self.dir, "camera_calib.yaml").write_text("width: 640\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def _vehicle(self, vid: str, calib: bool = False) -> None:
        vdir = Path(self.dir, "vehicles", vid)
        vdir.mkdir(parents=True)
        (vdir / "robot.yaml").write_text("/**:\n  ros__parameters: {}\n", encoding="utf-8")
        if calib:
            (vdir / "camera_calib.yaml").write_text("width: 640\n", encoding="utf-8")

    def test_vehicle_with_own_lens(self):
        """その車のフォルダにレンズの値があれば、それを使う"""
        self._vehicle("AGV-02", calib=True)
        vf = vehicle_files(self.dir, "AGV-02")
        self.assertTrue(vf.found)
        self.assertEqual(vf.robot_yaml, os.path.join(self.dir, "vehicles", "AGV-02", "robot.yaml"))
        self.assertEqual(vf.camera_calib, os.path.join(self.dir, "vehicles", "AGV-02", "camera_calib.yaml"))

    def test_vehicle_without_own_lens_uses_shared(self):
        """その車のフォルダにレンズの値が無ければ、共通の camera_calib.yaml を使う"""
        self._vehicle("AGV-02")
        vf = vehicle_files(self.dir, "AGV-02")
        self.assertTrue(vf.found)
        self.assertEqual(vf.camera_calib, os.path.join(self.dir, "camera_calib.yaml"))

    def test_unknown_vehicle(self):
        """その車のフォルダが無ければ、共通の設定だけで動く（found が False）"""
        vf = vehicle_files(self.dir, "AGV-09")
        self.assertFalse(vf.found)
        self.assertIsNone(vf.robot_yaml)
        self.assertEqual(vf.camera_calib, os.path.join(self.dir, "camera_calib.yaml"))

    def test_empty_id(self):
        vf = vehicle_files(self.dir, "")
        self.assertFalse(vf.found)
        self.assertEqual(vf.camera_calib, os.path.join(self.dir, "camera_calib.yaml"))


class RealConfigTest(unittest.TestCase):
    """リポジトリにある設定ファイルの分け方"""

    def test_agv01_exists(self):
        self.assertTrue(vehicle_files(str(CONFIG), "AGV-01").found)

    def test_shared_robot_yaml_has_no_per_vehicle_values(self):
        """車ごとに違う値は、共通の robot.yaml に書かない（書くと、どちらが効いているか分からなくなる）"""
        shared = _params(CONFIG / "robot.yaml")
        for key in PER_VEHICLE_KEYS:
            self.assertFalse(has_key(shared, key), f"robot.yaml に {key} がある")

    def test_every_vehicle_has_all_per_vehicle_values(self):
        """どの車のファイルにも、車ごとの値が全部ある（足りないとコードの初期値で走ってしまう）"""
        vehicles = sorted(p for p in (CONFIG / "vehicles").iterdir() if p.is_dir())
        self.assertTrue(vehicles)
        for vdir in vehicles:
            p = _params(vdir / "robot.yaml")
            for key in PER_VEHICLE_KEYS:
                self.assertTrue(has_key(p, key), f"{vdir.name}/robot.yaml に {key} が無い")
            for key in ("gain_mps", "deadband", "min_throttle"):
                self.assertIn(key, p["speed_model"], f"{vdir.name}/robot.yaml の speed_model に {key} が無い")

    def test_vehicle_files_only_hold_per_vehicle_values(self):
        """車のファイルには、車ごとの値だけを置く（共通の値は robot.yaml にまとめる）"""
        for vdir in (CONFIG / "vehicles").iterdir():
            if not vdir.is_dir():
                continue
            p = _params(vdir / "robot.yaml")
            self.assertLessEqual(set(p), {"speed_model", "vehicle", "camera_mount"}, vdir.name)
            self.assertEqual(set(p.get("vehicle", {})), {"max_steer_deg"}, vdir.name)

    def test_has_key(self):
        self.assertTrue(has_key({"a": {"b": 1}}, "a.b"))
        self.assertFalse(has_key({"a": {"b": 1}}, "a.c"))
        self.assertFalse(has_key({"a": 1}, "a.b"))


if __name__ == "__main__":
    unittest.main()
