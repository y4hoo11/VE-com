"""いちばん弱いスロットル（speed_model.min_throttle）と、シミュレーターの車の値（sim_truth）のテスト。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_min_throttle.py -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.drive_model import CmdVelConverter, SpeedModel  # noqa: E402
from agv_main.robot_core import ROBOT_DEFAULTS, RobotCore, deep_merge  # noqa: E402
from agv_main.sim_world import sim_truth  # noqa: E402

FLOOR = 0.087


def model(**kw) -> SpeedModel:
    cfg = {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": FLOOR, "reverse_scale": 0.65}
    cfg.update(kw)
    return SpeedModel(cfg)


class TestMinThrottle(unittest.TestCase):
    def test_slow_forward_is_raised_to_floor(self):
        """実機が速くて gain_mps を上げても、いちばん遅い前進のスロットルは下限より弱くならない"""
        sm = model(gain_mps=6.0)                                  # 0.06 + 0.08 / 6.0 = 0.073 になるところ
        self.assertAlmostEqual(sm.speed_to_thr(0.08), FLOOR)
        self.assertAlmostEqual(sm.drive_thr(0.02), FLOOR)
        self.assertAlmostEqual(SpeedModel({"deadband": 0.06, "gain_mps": 6.0, "min_speed": 0.08}).speed_to_thr(0.08),
                               0.06 + 0.08 / 6.0)                 # 書かなければ今まで通り

    def test_slow_reverse_is_raised_to_floor(self):
        """後退は reverse_scale で弱くなるが、下限より弱くはしない"""
        sm = model()
        self.assertAlmostEqual(sm.drive_thr(-0.08), -FLOOR)       # 0.06 + 0.033 × 0.65 = 0.082 になるところ
        self.assertLess(sm.drive_thr(-0.30), -FLOOR)              # 速い後退はそのまま

    def test_fast_command_unchanged(self):
        sm = model()
        self.assertAlmostEqual(sm.speed_to_thr(0.40), 0.06 + 0.40 / 2.4)

    def test_stop_stays_zero(self):
        sm = model()
        self.assertEqual(sm.speed_to_thr(0.0), 0.0)
        conv = CmdVelConverter({"wheelbase": 0.257, "max_steer_deg": 25.0}, sm)
        self.assertEqual(conv.convert(0.0, 0.3)[1], 0.0)           # ハンドルだけ切るときも走らない

    def test_robot_core_creep_and_slowdown_use_floor(self):
        """ゆっくり進む・減速のスロットルも下限より弱くしない"""
        cfg = deep_merge(ROBOT_DEFAULTS, {"speed_model": {"gain_mps": 6.0, "min_speed": 0.08, "min_throttle": FLOOR},
                                          "safety": {"creep_throttle": 0.07}, "autocal": {"enabled": False}})
        core = RobotCore(cfg, autocal_threaded=False)
        self.assertAlmostEqual(core.guard.creep_thr, FLOOR)
        self.assertAlmostEqual(core.guard.min_thr, FLOOR)

    def test_slowdown_floor_with_zero_min_speed(self):
        """min_speed を 0 にしても、減速したときのスロットルは下限より弱くしない"""
        cfg = deep_merge(ROBOT_DEFAULTS, {"speed_model": {"min_speed": 0.0, "min_throttle": FLOOR},
                                          "autocal": {"enabled": False}})
        self.assertAlmostEqual(RobotCore(cfg, autocal_threaded=False).guard.min_thr, FLOOR)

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
