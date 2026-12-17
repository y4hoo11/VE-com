"""速さの換算を実測で決める計算（speed_fit.py）のテスト。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 test/test_speed_fit.py
"""
from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.drive_model import SpeedModel  # noqa: E402
from agv_main.speed_fit import closing_speed, fit_speed_model, front_distance  # noqa: E402


def scan_with_wall(dist: float, yaw_deg: float = 0.0, n: int = 360):
    """真正面 dist [m] に壁（LiDAR の向きが yaw_deg ずれている）。ほかの向きは遠く"""
    inc = 2 * math.pi / n
    a = -math.pi + inc * np.arange(n)
    r = np.full(n, 8.0)
    base = a + math.radians(yaw_deg)
    base = (base + math.pi) % (2 * math.pi) - math.pi
    front = np.abs(base) < math.radians(20)
    r[front] = dist / np.cos(base[front])
    return list(r), -math.pi, inc


class TestSpeedFit(unittest.TestCase):
    def test_front_distance(self):
        self.assertAlmostEqual(front_distance(*scan_with_wall(3.0)), 3.0, places=2)
        # LiDAR が 90° 回して付けてあっても、laser.yaw_deg を入れれば正面を見る
        r, a0, inc = scan_with_wall(2.5, yaw_deg=90.0)
        self.assertAlmostEqual(front_distance(r, a0, inc, yaw_deg=90.0), 2.5, places=2)
        self.assertIsNone(front_distance([float("inf")] * 10, 0.0, 0.1))

    def test_closing_speed(self):
        samples = [(t, 4.0 - 0.5 * max(0.0, t - 0.5)) for t in np.arange(0, 3.0, 0.13)]   # 0.5 秒で走り出し、0.5 m/s
        self.assertAlmostEqual(closing_speed(samples, skip_s=1.0), 0.5, places=3)
        self.assertIsNone(closing_speed(samples[:8], skip_s=1.0))   # 短すぎる

    def test_fit_speed_model(self):
        true = SpeedModel({"deadband": 0.05, "gain_mps": 5.0})
        pts = [(thr, true.thr_to_speed(thr)) for thr in (0.10, 0.14, 0.18)]
        g, db = fit_speed_model(pts, deadband_now=0.06)
        self.assertAlmostEqual(g, 5.0, places=3)
        self.assertAlmostEqual(db, 0.05, places=3)
        g1, db1 = fit_speed_model(pts[:1], deadband_now=0.06)          # 1 つだけ → 遊びは今のまま
        self.assertAlmostEqual(db1, 0.06)
        self.assertAlmostEqual(g1, pts[0][1] / (0.10 - 0.06))
        self.assertIsNone(fit_speed_model([], 0.06))


if __name__ == "__main__":
    unittest.main(verbosity=2)
