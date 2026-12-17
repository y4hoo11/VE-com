"""走りながらの自動補正（autocal.py・laser_odom.py）のテスト。ROS はいらない。
シミュレーター（sim_world）で「本当は換算の 2 倍速く、ハンドルの効きも違う車」を走らせて、学習できるかを見る。

    cd edge_ai/ros2_ws/src/agv_main
    python3 test/test_autocal.py
"""
from __future__ import annotations

import copy
import math
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agv_main.laser_odom import ScanMatcher  # noqa: E402
from agv_main.robot_core import ROBOT_DEFAULTS, RobotCore, scan_to_points  # noqa: E402
from agv_main.sim_world import SimWorld  # noqa: E402

MAP = ROOT.parent / "agv_navigation" / "maps" / "classroom.yaml"
MOUNT = (0.05, 0.0, 0.0)


def drive(phases, true_gain=4.8, true_steer=30.0, flip_imu=False, autocal=None, seed=4):
    """phases = [(v, ω, 秒)]。戻り値 (RobotCore, SimWorld, 各区間の [本当の速さ, 本当の距離, オドメトリの距離])"""
    c = copy.deepcopy(ROBOT_DEFAULTS)
    c["vehicle"].update({"length": 0.45, "width": 0.20})
    c["speed_model"].update({"gain_mps": 2.4, "deadband": 0.06, "min_speed": 0.08})
    if autocal:
        c["autocal"].update(autocal)
    core = RobotCore(c, autocal_threaded=False)
    w = SimWorld(str(MAP), start=(3.0, 3.0, 0.0), seed=seed, true_gain=true_gain, deadband=0.06,
                 max_steer_deg=true_steer, length=0.45, width=0.20)
    t, t_scan, out = 1000.0, 0.0, []
    for v, wz, dur in phases:
        px, py, _ = w.pose()
        d0, true_d, end = core.odom.state.distance, 0.0, t + dur
        while t < end:
            t += 0.05
            core.set_cmd_vel(v, wz, t)
            d = core.step(t)
            w.set_command(d.steer, d.throttle)
            for _ in range(2):
                w.step(0.025)
            x, y, _ = w.pose()
            true_d += math.hypot(x - px, y - py)
            px, py = x, y
            yaw = -w.yaw_meas if flip_imu else w.yaw_meas
            core.on_telemetry({"ms": int(t * 1000), "thr": d.throttle, "steer": d.steer,
                               "yaw_deg": math.degrees(yaw), "imu_ok": True}, t)
            if t - t_scan >= 0.13:
                t_scan = t
                core.set_scan(*w.laser_scan(MOUNT), t)
        out.append((w.v, true_d, core.odom.state.distance - d0))
    return core, w, out


class TestLaserOdom(unittest.TestCase):
    def test_match_measures_motion(self):
        """LiDAR の重ね合わせで、前後の動きが数 mm の誤差で測れる"""
        sm = ScanMatcher()
        w = SimWorld(str(MAP), start=(3.0, 3.0, 0.0), seed=2)
        w.set_command(0.5, 0.25)
        for _ in range(30):
            w.step(0.02)

        def pts():
            return scan_to_points(*w.laser_scan(MOUNT), MOUNT, 0.12, 8.0)
        prev, (x0, y0, t0), errs, yaw_errs = sm.prepare(pts()), w.pose(), [], []
        for _ in range(15):
            for _ in range(6):
                w.step(0.13 / 6)
            x1, y1, t1 = w.pose()
            true_dx = math.cos(t0) * (x1 - x0) + math.sin(t0) * (y1 - y0)
            cur = sm.prepare(pts())
            m = sm.match(prev, cur)
            self.assertIsNotNone(m)
            errs.append(m.dx - true_dx)
            yaw_errs.append(m.dyaw - (t1 - t0))
            prev, x0, y0, t0 = cur, x1, y1, t1
        self.assertLess(abs(np.mean(errs)), 0.003)
        self.assertLess(np.std(errs), 0.01)
        self.assertLess(np.mean(np.abs(yaw_errs)), math.radians(0.3))   # 向きの誤差も平均 0.3° 以内

    def test_no_match_without_points(self):
        sm = ScanMatcher()
        self.assertIsNone(sm.prepare(np.empty((0, 2))))
        self.assertIsNone(sm.match(None, None))


class TestAutoCal(unittest.TestCase):
    def test_learns_speed_and_steer(self):
        """本当は 2 倍速い車: 補正を学習して、指令の速さで本当に走るようになる。舵角 30° も学習する"""
        core, w, out = drive([(0.2, 0.0, 6.0), (0.2, 0.0, 3.0), (0.2, 0.208, 8.0)])
        info = core.autocal.info(2.4)
        self.assertGreater(info["speedScaleFwd"], 1.7)
        self.assertLess(info["speedScaleFwd"], 2.2)
        self.assertGreater(info["gainFwd"], 4.0)                 # robot.yaml の gain_mps のおすすめ（本当は 4.8）
        real_v, true_d, odom_d = out[1]
        self.assertAlmostEqual(real_v, 0.2, delta=0.035)         # 学習後は、指令 0.2 m/s で本当に 0.2 m/s くらい
        self.assertAlmostEqual(odom_d, true_d, delta=0.12 * true_d)   # オドメトリの距離も合う
        self.assertIsNotNone(info["maxSteerDeg"])
        self.assertAlmostEqual(info["maxSteerDeg"], 30.0, delta=3.0)
        self.assertAlmostEqual(core.converter.max_steer, math.radians(info["maxSteerDeg"]), delta=0.01)   # 変換にも入っている
        self.assertTrue(info["imuSignOk"])
        self.assertGreater(info["laserOk"], 0.8)

    def test_not_used_until_learned_or_when_off(self):
        """学習が足りない間・使わない設定なら、今の換算のまま"""
        core, _, _ = drive([(0.2, 0.0, 0.5)])
        self.assertEqual(core.autocal.speed_scale(1), 1.0)
        core, w, out = drive([(0.2, 0.0, 6.0)], autocal={"apply_speed": False, "apply_steer": False})
        self.assertEqual(core.autocal.speed_scale(1), 1.0)
        self.assertGreater(core.autocal.info(2.4)["speedScaleFwd"], 1.7)   # 学習はする（表示用）
        self.assertGreater(out[0][0], 0.3)                         # でも使わないので速いまま
        core, _, _ = drive([(0.2, 0.0, 3.0)], autocal={"enabled": False})
        self.assertEqual(core.autocal.info(2.4)["speedLearned"], [0, 0])

    def test_imu_sign_warning(self):
        """ジャイロの向きが逆なら、知らせる（imuSignOk が False）"""
        core, _, _ = drive([(0.2, 0.0, 6.0), (0.2, 0.0, 3.0), (0.2, 0.208, 8.0)], flip_imu=True)
        self.assertFalse(core.autocal.info(2.4)["imuSignOk"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
