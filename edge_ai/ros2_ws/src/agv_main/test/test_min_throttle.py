"""いちばん弱いスロットル（speed_model.min_throttle）と、シミュレーターの車の値（sim_truth）のテスト。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_min_throttle.py -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np  # noqa: E402

from agv_main.drive_model import floor_throttle  # noqa: E402
from agv_main.robot_core import ROBOT_DEFAULTS, RobotCore, deep_merge  # noqa: E402
from agv_main.safety import SLOW  # noqa: E402
from agv_main.sim_world import sim_truth  # noqa: E402

FLOOR = 0.087
NOW = 1000.0


def core(**speed_model) -> RobotCore:
    sm = {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": FLOOR, "reverse_scale": 0.65}
    sm.update(speed_model)
    c = RobotCore(deep_merge(ROBOT_DEFAULTS, {"speed_model": sm, "autocal": {"enabled": False},
                                              "vehicle": {"max_steer_rate": 0.0}}), autocal_threaded=False)
    return c


def sent(c: RobotCore, v: float, points=None) -> tuple[float, str]:
    """速度の指令 v を出したとき、ESP32 へ送るスロットルと安全ガードの状態"""
    c.set_cmd_vel(v, 0.0, NOW)
    c.points, c.scan_time = (np.empty((0, 2)) if points is None else np.array(points, dtype=float)), NOW
    d = c.step(NOW)
    return d.throttle, d.result.state


class TestFloorThrottle(unittest.TestCase):
    def test_floor(self):
        self.assertAlmostEqual(floor_throttle(0.05, FLOOR), FLOOR)
        self.assertAlmostEqual(floor_throttle(-0.05, FLOOR), -FLOOR)
        self.assertAlmostEqual(floor_throttle(0.2, FLOOR), 0.2)
        self.assertEqual(floor_throttle(0.0, FLOOR), 0.0)            # 止まるはそのまま
        self.assertAlmostEqual(floor_throttle(0.05, 0.0), 0.05)     # 決めていなければ今まで通り


class TestSentThrottle(unittest.TestCase):
    """ESP32 へ送るスロットルは、どの道を通っても下限より弱くならない（RobotCore.step の出口でかける）"""

    def test_slow_forward_with_high_gain(self):
        """実機が速くて gain_mps を上げると、換算では 0.06 + 0.08 / 6.0 = 0.073 になる"""
        self.assertAlmostEqual(sent(core(gain_mps=6.0), 0.08)[0], FLOOR)

    def test_slow_reverse(self):
        """後退は reverse_scale で弱くなる（換算では 0.06 + 0.033 × 0.65 = 0.082）"""
        self.assertAlmostEqual(sent(core(), -0.08)[0], -FLOOR)

    def test_slowdown_with_zero_min_speed(self):
        """min_speed を 0 にすると、安全ガードの減速の下限は 0 になる。それでも下限より弱く送らない"""
        thr, state = sent(core(min_speed=0.0), 0.10, points=[[0.66, 0.0]])   # 前の端（0.21m）から 0.45m 先
        self.assertEqual(state, SLOW)
        self.assertAlmostEqual(thr, FLOOR)

    def test_fast_and_stop_unchanged(self):
        self.assertAlmostEqual(sent(core(), 0.40)[0], 0.06 + 0.40 / 2.4)
        self.assertEqual(sent(core(), 0.0)[0], 0.0)

    def test_robot_yaml_default_floor(self):
        self.assertEqual(ROBOT_DEFAULTS["speed_model"]["min_throttle"], FLOOR)


class TestSimTruth(unittest.TestCase):
    def test_follows_robot_yaml_when_zero(self):
        """sim.true_* が 0 なら、シミュレーターの車は robot.yaml（実機を測った値）と同じに走る"""
        self.assertEqual(sim_truth({"true_gain_mps": 0.0, "true_deadband": 0.0, "true_max_steer_deg": 0.0},
                                   {"gain_mps": 3.1, "deadband": 0.05}, {"max_steer_deg": 21.0}),
                         (3.1, 0.05, 21.0))

    def test_override(self):
        self.assertEqual(sim_truth({"true_gain_mps": 2.2, "true_deadband": 0.07, "true_max_steer_deg": 28.0},
                                   {"gain_mps": 3.1, "deadband": 0.05}, {"max_steer_deg": 21.0}),
                         (2.2, 0.07, 28.0))


if __name__ == "__main__":
    unittest.main()
