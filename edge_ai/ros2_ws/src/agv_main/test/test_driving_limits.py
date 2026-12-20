"""運行管理システムから届く走行の設定（agv/config/driving。SETTINGS-064・108）を読む所のテスト（ROS はいらない）。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agv_main.driving_limits import DrivingLimits, nav2_velocity_limits, parse_driving_limits  # noqa: E402


class TestParseDrivingLimits(unittest.TestCase):
    def test_reads_both_values(self):
        self.assertEqual(parse_driving_limits({"max_speed": 0.3, "obstacle_distance": 0.6}), DrivingLimits(0.3, 0.6))
        self.assertEqual(parse_driving_limits({"max_speed": 0.12, "obstacle_distance": 2}), DrivingLimits(0.12, 2.0))   # 範囲の端

    def test_ignores_wrong_shapes_and_out_of_range(self):
        """形が違う・範囲の外なら、どちらも使わない（車両は今の値のまま走る）"""
        for payload in (
            {"max_speed": 0.51, "obstacle_distance": 0.6},     # 最高速度が範囲の外
            {"max_speed": 0.11, "obstacle_distance": 0.6},
            {"max_speed": 0.3, "obstacle_distance": 0.1},      # 障害物の距離が範囲の外
            {"max_speed": 0.3},                                # 片方が無い
            {"max_speed": "0.3", "obstacle_distance": 0.6},    # 数でない
            {"max_speed": True, "obstacle_distance": 0.6},
            {"max_speed": float("nan"), "obstacle_distance": 0.6},
            {},
            [0.3, 0.6],
            None,
        ):
            with self.subTest(payload=payload):
                self.assertIsNone(parse_driving_limits(payload))


class TestRangesMatchSettings(unittest.TestCase):
    def test_same_ranges_as_settings(self):
        """範囲は、運行管理システムの設定項目（packages/domain の settingItems.ts）と同じ。
        片方だけ変えると、運行管理システムが送った値を、車両が範囲の外として黙って使わなくなるため"""
        import re
        from agv_main.driving_limits import MAX_SPEED_RANGE, OBSTACLE_RANGE
        path = ROOT.parents[3] / "packages" / "domain" / "src" / "settings" / "settingItems.ts"
        if not path.exists():   # 変異テスト（mutmut）は agv_main だけの写しで回るので、リポジトリの外になる
            self.skipTest("settingItems.ts が見つからない（リポジトリの外で回している）")
        src = path.read_text(encoding="utf-8")

        def num_range(key):
            m = re.search(rf"^\s*{key}: \{{.*num: \{{ min: ([\d.]+), max: ([\d.]+)", src, re.M)
            self.assertIsNotNone(m, f"settingItems.ts に {key} の範囲が見つかりません")
            return (float(m.group(1)), float(m.group(2)))

        self.assertEqual(num_range("maxSpeed"), MAX_SPEED_RANGE)
        self.assertEqual(num_range("obstacle"), OBSTACLE_RANGE)


class TestNav2VelocityLimits(unittest.TestCase):
    BASE_MAX = [0.5, 0.0, 2.0]     # nav2_params.yaml の velocity_smoother
    BASE_MIN = [-0.3, 0.0, -2.0]

    def test_forward_is_capped_at_max_speed(self):
        """SETTINGS-064 最高速度 0.30 m/s なら、自律走行は前へ 0.30 m/s を超えない（横・回転は変えない）"""
        vmax, vmin = nav2_velocity_limits(0.30, self.BASE_MAX, self.BASE_MIN)
        self.assertEqual(vmax, [0.30, 0.0, 2.0])
        self.assertEqual(vmin, [-0.30, 0.0, -2.0])

    def test_reverse_keeps_the_slower_of_file_and_setting(self):
        """後ろへは、nav2_params.yaml の 0.3 m/s と最高速度の遅い方"""
        self.assertEqual(nav2_velocity_limits(0.50, self.BASE_MAX, self.BASE_MIN), ([0.50, 0.0, 2.0], [-0.3, 0.0, -2.0]))
        self.assertEqual(nav2_velocity_limits(0.12, self.BASE_MAX, self.BASE_MIN), ([0.12, 0.0, 2.0], [-0.12, 0.0, -2.0]))


if __name__ == "__main__":
    unittest.main()
