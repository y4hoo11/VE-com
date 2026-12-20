"""指令の速さ → スロットル → パルス幅 の途中の値（drive_chain.py・RobotCore.last_chain）のテスト。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_drive_chain.py -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np  # noqa: E402

from agv_main.drive_chain import ChainLog, DriveChain, describe, guard_input, log_line  # noqa: E402
from agv_main.esc_pulse import DEFAULTS  # noqa: E402
from agv_main.robot_core import ROBOT_DEFAULTS, RobotCore, deep_merge  # noqa: E402

CAR = dict(DEFAULTS, thr_invert=1, max_thr=200, esc_deadband_us=40, esc_fwd_us=350, esc_rev_us=500)
NOW = 1000.0


def core(**speed_model) -> RobotCore:
    sm = {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": 0.087, "reverse_scale": 1.0}
    sm.update(speed_model)
    return RobotCore(deep_merge(ROBOT_DEFAULTS, {"speed_model": sm, "autocal": {"enabled": False},
                                                 "vehicle": {"max_steer_rate": 0.0}}), autocal_threaded=False)


def step(c: RobotCore, v: float):
    c.set_cmd_vel(v, 0.0, NOW)
    c.points, c.scan_time = np.empty((0, 2)), NOW
    return c.step(NOW)


class TestCoreChain(unittest.TestCase):
    def test_slow_forward_is_raised_then_floored(self):
        """0.05 m/s → min_speed 0.08 に引き上げ → 0.06 + 0.08 / 6.0 = 0.0733 → 下限 0.087 → 87‰"""
        c = core(gain_mps=6.0)
        d = step(c, 0.05)
        ch = c.last_chain
        self.assertAlmostEqual(ch.cmd_v, 0.05)
        self.assertAlmostEqual(ch.speed, 0.08)
        self.assertAlmostEqual(ch.thr_conv, 0.06 + 0.08 / 6.0)
        self.assertAlmostEqual(ch.thr_guard, ch.thr_conv)
        self.assertAlmostEqual(ch.thr_out, d.throttle)     # 送った値と同じ（走り方は変えていない）
        self.assertEqual(ch.sent_pm, 87)

    def test_reverse(self):
        c = core()
        d = step(c, -0.10)
        self.assertAlmostEqual(c.last_chain.speed, -0.10)
        self.assertEqual(c.last_chain.sent_pm, int(round(d.throttle * 1000)))
        self.assertLess(c.last_chain.sent_pm, 0)

    def test_no_command_is_none(self):
        c = core()
        c.points, c.scan_time = np.empty((0, 2)), NOW
        c.step(NOW)
        self.assertIsNone(c.last_chain)


class TestDescribe(unittest.TestCase):
    CH = DriveChain(0.05, 0.08, 0.0933, 0.0933, 0.0933)

    def test_with_params(self):
        d = describe(self.CH, CAR)
        self.assertEqual(d["sentPm"], 93)
        self.assertEqual(d["esc"], {"pm": 93, "us": 1418, "dir": "前進", "param": "esc_rev_us", "clipped": False})

    def test_without_params(self):
        self.assertNotIn("esc", describe(self.CH, None))
        self.assertIn("パラメータが読めていない", log_line(self.CH, None))

    def test_log_line(self):
        s = log_line(self.CH, CAR)
        self.assertIn("指令 0.050 m/s → 引き上げ 0.080 m/s → 換算 0.093", s)
        self.assertIn("ESP32 へ +93‰ → 約 1418 µs（車の前進・esc_rev_us（thr_invert 1 のため、車の前進はこちら））", s)

    def test_log_line_clipped(self):
        s = log_line(DriveChain(1.0, 1.0, 0.476, 0.3, 0.3), CAR)
        self.assertIn("max_thr 200‰ で +200‰ に切られる", s)

    def test_log_line_stopped_by_guard(self):
        s = log_line(DriveChain(0.1, 0.12, 0.11, 0.0, 0.0), CAR)
        self.assertTrue(s.startswith("止める: "))
        self.assertIn("安全ガード後 0.000", s)
        self.assertIn("1500 µs（止まる）", s)


class TestChainLog(unittest.TestCase):
    def test_only_on_change_and_at_most_1hz(self):
        log = ChainLog(1.0)
        a, b = DriveChain(0.1, 0.1, 0.1, 0.1, 0.1), DriveChain(0.2, 0.2, 0.14, 0.14, 0.14)
        self.assertFalse(log.check(None, 0.0))   # 起動したばかりで止まっている → 出さない
        self.assertTrue(log.check(a, 0.0))
        self.assertFalse(log.check(a, 0.05))     # 同じ
        self.assertFalse(log.check(b, 0.5))      # 変わったが 1 秒たっていない
        self.assertTrue(log.check(b, 1.0))
        self.assertFalse(log.check(b, 5.0))
        self.assertTrue(log.check(None, 5.05))   # 止まったら 1 回
        self.assertFalse(log.check(None, 5.1))


if __name__ == "__main__":
    unittest.main()


class TestGuardInput(unittest.TestCase):
    """agv/safety の "thrIn"（安全ガードが判断に使ったスロットル）。marker_check が同じスロットルで止める所を出す（2026-12-18 から）"""

    def test_is_what_the_guard_evaluates(self):
        c = core(gain_mps=6.0)
        seen = []
        orig = c.guard.evaluate

        def spy(now, steer, thr, *a, **kw):
            seen.append(thr)
            return orig(now, steer, thr, *a, **kw)
        c.guard.evaluate = spy
        d = step(c, 0.05)
        self.assertAlmostEqual(guard_input(c.last_chain), round(seen[-1], 3))
        self.assertAlmostEqual(guard_input(c.last_chain), 0.073)     # min_throttle（0.087）で上げる前
        self.assertAlmostEqual(d.throttle, 0.087)                    # ESP32 へは下限で上げた値

    def test_not_driving(self):
        self.assertEqual(guard_input(None), 0.0)
