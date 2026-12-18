"""agv_main の「判断」部分のテスト（ROS も実機もいらない）。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test -q
    （colcon test --packages-select agv_main でも動く）
"""
from __future__ import annotations

import copy
import math
import os
import sys
import time
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agv_main import protocol  # noqa: E402
from agv_main.drive_model import CmdVelConverter, SpeedModel, WheelOdometry  # noqa: E402
from agv_main.robot_core import ROBOT_DEFAULTS, RobotCore, deep_merge, scan8, scan_to_points  # noqa: E402
from agv_main.rplidar_a1 import bin_scan, decode_node  # noqa: E402
from agv_main.safety import BLOCKED, CLEAR, CREEP, ESTOP, HOLD, NO_COMMAND, NO_LIDAR, SLOW, SafetyGuard  # noqa: E402
from agv_main.sim_world import SimWorld  # noqa: E402

MAP = ROOT.parent / "agv_navigation" / "maps" / "demo_map.yaml"


def guard_cfg():
    c = dict(ROBOT_DEFAULTS["safety"])
    c.update({"robot_length": 0.42, "robot_width": 0.19, "wheelbase": 0.257, "max_steer_deg": 25.0})
    return c


class TestProtocol(unittest.TestCase):
    def test_roundtrip(self):
        line = protocol.drive(15, 0.25, -0.3).decode()
        self.assertEqual(line, "$D,15,250,-300*45\n")
        self.assertEqual(protocol.parse(line), ["D", "15", "250", "-300"])

    def test_bad_checksum(self):
        self.assertIsNone(protocol.parse("$D,15,250,-300*46"))
        self.assertIsNone(protocol.parse("D,15*00"))

    def test_telemetry(self):
        body = "T,1234,-9050,1500,7800,350,-1,25,300,-200,42"
        t = protocol.parse_telemetry(protocol.parse(f"${body}*{protocol.checksum(body)}"))
        self.assertAlmostEqual(t["yaw_deg"], -90.5)
        self.assertAlmostEqual(t["vbat"], 7.8)
        self.assertTrue(t["estop"] and t["imu_ok"] and t["pwm_ok"])
        self.assertFalse(t["watchdog"])
        self.assertAlmostEqual(t["thr"], 0.3)


class TestLidar(unittest.TestCase):
    def test_node(self):
        q, s = 15, 1
        angle_q6 = int(90.0 * 64)
        dist_q2 = 1000 * 4
        b = bytes([(q << 2) | ((1 - s) << 1) | s, ((angle_q6 & 0x7F) << 1) | 1, angle_q6 >> 7, dist_q2 & 0xFF, dist_q2 >> 8])
        start, qq, a, d = decode_node(b)
        self.assertTrue(start)
        self.assertEqual(qq, 15)
        self.assertAlmostEqual(a, 90.0)
        self.assertAlmostEqual(d, 1000.0)
        self.assertIsNone(decode_node(bytes([b[0], b[1] & 0xFE, b[2], b[3], b[4]])))

    def test_bin_scan_same_as_rplidar_ros(self):
        """rplidar_ros と同じ向き: ROS の角度 = π − 生の角度（生 180° → 0°, 生 90° → +90°, 生 270° → −90°）"""
        r = bin_scan([180.0, 90.0, 270.0], [1000, 2000, 3000], [15, 15, 15], 360, 1, 0.1, 8.0)
        inc = 2 * math.pi / 360

        def at(deg):
            return r[int(round((math.radians(deg) + math.pi) / inc)) % 360]
        self.assertAlmostEqual(at(0), 1.0)
        self.assertAlmostEqual(at(90), 2.0)
        self.assertAlmostEqual(at(-90), 3.0)
        self.assertEqual(int(np.isfinite(r).sum()), 3)


class TestSafety(unittest.TestCase):
    def setUp(self):
        self.g = SafetyGuard(guard_cfg())
        self.now = 1000.0

    def ev(self, steer, thr, pts, cmd_age=0.0, scan_age=0.0, moving=None):
        return self.g.evaluate(self.now, steer, thr, self.now - cmd_age, pts, self.now - scan_age, last_cmd_moving=moving)

    def test_clear_hold_slow(self):
        self.assertEqual(self.ev(0.0, 0.3, np.array([[3.0, 0.0]])).state, CLEAR)
        r = self.ev(0.0, 0.3, np.array([[0.45, 0.0]]))
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))
        r = self.ev(0.0, 0.3, np.array([[0.85, 0.0]]))
        self.assertEqual(r.state, SLOW)
        self.assertLess(r.throttle, 0.3)
        self.assertEqual(self.ev(0.0, 0.3, np.array([[-0.3, 0.0]])).state, CLEAR)    # 後ろは関係ない
        self.assertEqual(self.ev(0.0, -0.3, np.array([[-0.4, 0.0]])).state, HOLD)    # 後退なら止まる

    def test_obstacle_distance_from_settings(self):
        """SETTINGS-108 設定の「障害物の距離」が 0.45 から 0.60 m に変わったら、障害物まで 0.60 m で止まる。
        減速を始める距離は、robot.yaml の2つの差（0.45 と 1.2 なら 0.75 m）を保って 1.35 m にする"""
        c = guard_cfg()
        c.update({"stop_distance": 0.45, "slow_distance": 1.2, "speed_gain": 0.0, "approach_window_s": 0.0})
        self.g = SafetyGuard(c)
        front = 0.21                                         # 車の中心から前端まで
        at = lambda d: np.array([[front + d, 0.0]])          # noqa: E731  前端から d [m] 先の物
        self.assertEqual(self.ev(0.0, 0.3, at(0.55)).state, SLOW)      # 0.45 m のときは、0.55 m 先なら減速だけ
        self.assertEqual(self.ev(0.0, 0.3, at(1.30)).state, CLEAR)

        self.g.set_obstacle_distance(0.60)

        self.assertEqual((self.g.stop_d, round(self.g.slow_d, 2)), (0.60, 1.35))
        r = self.ev(0.0, 0.3, at(0.55))
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))          # 0.60 m より近いので止まる
        self.assertEqual(self.ev(0.0, 0.3, at(1.30)).state, SLOW)      # 1.35 m より近いので減速を始める
        self.assertEqual(self.ev(0.0, 0.3, at(1.40)).state, CLEAR)

    def test_steering_corridor(self):
        side = np.array([[0.5, 0.35]])
        self.assertEqual(self.ev(0.0, 0.3, side).state, CLEAR)
        left = self.ev(1.0, 0.3, side)
        self.assertIn(left.state, (HOLD, SLOW))

    def test_corner_zone_only_when_steering(self):
        """斜め前の物: まっすぐなら見ない。切っている側だけ、ハンドルを切ったときに止まる"""
        front = 0.21                                     # 車の中心から前端まで（全長 0.42 の半分）
        left_diag = np.array([[front + 0.20, 0.25]])      # 帯（中心から 0.145）の外。左斜め前
        self.assertEqual(self.ev(0.0, 0.3, left_diag).state, CLEAR)       # まっすぐ: 今まで通り
        self.assertEqual(self.ev(0.05, 0.3, left_diag).state, CLEAR)      # ほんの少し（10% 未満）: 見ない
        r = self.ev(0.6, 0.3, left_diag)                                   # 左に 60%: 止まる
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))
        self.assertIn("左斜め前", r.reason)
        self.assertEqual(r.steer, 0.6)                                     # ハンドルはそのまま（切り直して逃げられる）
        r = self.ev(-0.6, 0.3, left_diag)                                  # 右に切っているなら左は見ない
        self.assertNotIn("斜め", r.reason)
        self.assertEqual(self.ev(-0.6, 0.3, np.array([[front + 0.20, -0.25]])).state, HOLD)   # 右の物なら止まる

    def test_corner_zone_grows_with_steer(self):
        """範囲はハンドルの量に合わせて大きくなる（30% なら前へ 0.175・横へ 0.10）"""
        front = 0.21
        near = np.array([[front + 0.15, 0.18]])
        far = np.array([[front + 0.30, 0.25]])
        self.assertIn("左斜め前", self.ev(0.3, 0.3, near).reason)
        self.assertNotIn("斜め", self.ev(0.3, 0.3, far).reason)            # 30% では届かない
        self.assertIn("左斜め前", self.ev(0.6, 0.3, far).reason)           # 60% なら入る
        self.assertNotIn("斜め", self.ev(0.6, 0.3, np.array([[front + 0.40, 0.25]])).reason)  # 0.35 より先は見ない

    def test_corner_zone_reverse(self):
        """後退でハンドル左: 車のお尻は右へ回るので、右斜め後ろを見る"""
        back = 0.21
        r = self.ev(0.6, -0.3, np.array([[-(back + 0.20), -0.25]]))
        self.assertEqual(r.state, HOLD)
        self.assertIn("右斜め後ろ", r.reason)
        self.assertNotIn("斜め", self.ev(0.6, -0.3, np.array([[-(back + 0.20), 0.25]])).reason)
        self.assertEqual(self.ev(0.6, 0.0, np.array([[0.41, 0.25]])).state, CLEAR)   # 止まっているときは関係ない

    def test_corner_zone_off(self):
        c = guard_cfg()
        c["corner_ahead"] = 0.0
        g = SafetyGuard(c)
        r = g.evaluate(self.now, 0.6, 0.3, self.now, np.array([[0.41, 0.25]]), self.now)
        self.assertNotIn("斜め", r.reason)

    def press(self, g, seconds, steer, thr, pts, manual=True, dt=0.05):
        """同じ指令を seconds 秒押し続けたときの最後の結果（20Hz）"""
        r = None
        for _ in range(int(round(seconds / dt))):
            self.now += dt
            r = g.evaluate(self.now, steer, thr, self.now, pts, self.now, manual=manual)
        return r

    def test_creep_after_holding_5s(self):
        """手で操縦中: 障害物で止まっても、同じ向きに 5 秒押し続けたらゆっくり進む"""
        g = SafetyGuard(guard_cfg())
        pts = np.array([[0.21 + 0.30, 0.0]])            # 前 0.30m（止まる距離の内側）
        r = self.press(g, 4.9, 0.0, 0.3, pts)
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))
        self.assertIn("あと 1 秒", r.reason)
        r = self.press(g, 0.2, 0.0, 0.3, pts)
        self.assertEqual(r.state, CREEP)
        self.assertAlmostEqual(r.throttle, guard_cfg()["creep_throttle"])   # ゆっくり（creep_throttle）。0.3 は出さない

    def test_creep_needs_continuous_press_same_direction(self):
        g = SafetyGuard(guard_cfg())
        pts = np.array([[0.51, 0.0]])
        self.press(g, 3.0, 0.0, 0.3, pts)
        self.press(g, 0.1, 0.0, 0.0, pts)               # 一度離した → 数え直し
        self.assertEqual(self.press(g, 4.0, 0.0, 0.3, pts).state, HOLD)
        self.press(g, 0.1, 0.0, -0.3, np.empty((0, 2)))   # 逆向き → 数え直し
        self.assertEqual(self.press(g, 4.0, 0.0, 0.3, pts).state, HOLD)
        self.assertEqual(self.press(g, 1.1, 0.0, 0.3, pts).state, CREEP)

    def test_no_creep_in_autonomous(self):
        """Nav2 の自動運転（manual の合図なし）では、いくら押し続けても進まない"""
        g = SafetyGuard(guard_cfg())
        r = self.press(g, 20.0, 0.0, 0.3, np.array([[0.51, 0.0]]), manual=False)
        self.assertIn(r.state, (HOLD, BLOCKED))
        self.assertEqual(r.throttle, 0.0)
        self.assertNotIn("ゆっくり", r.reason)

    def test_creep_stops_when_too_close_and_works_for_corner(self):
        g = SafetyGuard(guard_cfg())
        r = self.press(g, 6.0, 0.0, 0.3, np.array([[0.21 + 0.03, 0.0]]))   # 前端から 3cm
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))
        self.assertIn("近すぎる", r.reason)
        g = SafetyGuard(guard_cfg())
        r = self.press(g, 5.1, 0.6, 0.3, np.array([[0.21 + 0.20, 0.25]]))   # 左斜め前でも同じ
        self.assertEqual(r.state, CREEP)
        self.assertIn("左斜め前", r.reason)

    def test_creep_resets_after_clear(self):
        """抜け出して 1 秒以上なにも無ければ、次の障害物ではまた 5 秒待つ"""
        g = SafetyGuard(guard_cfg())
        pts = np.array([[0.51, 0.0]])
        self.assertEqual(self.press(g, 5.1, 0.0, 0.3, pts).state, CREEP)
        self.press(g, 1.5, 0.0, 0.3, np.empty((0, 2)))
        self.assertEqual(self.press(g, 0.1, 0.0, 0.3, pts).state, HOLD)

    def test_creep_off(self):
        c = guard_cfg()
        c["creep_after_s"] = 0.0
        g = SafetyGuard(c)
        r = self.press(g, 10.0, 0.0, 0.3, np.array([[0.51, 0.0]]))
        self.assertEqual(r.throttle, 0.0)

    def test_creep_with_key_combos(self):
        """drive_window のキーの組み合わせ（W / W+A / W+D / S / S+A / S+D）でも、5 秒押し続けたらゆっくり進む。
        W+S の同時押しは「止まる」なので何もしない（drive_window → 変換 → 安全ガードを本物でつなぐ）"""
        from agv_main.drive_window import DriveKeys
        f = 0.21
        cases = [(["w"], [[f + 0.2, 0.0]], 1), (["w", "a"], [[f + 0.2, 0.25]], 1), (["w", "d"], [[f + 0.2, -0.25]], 1),
                 (["s"], [[-(f + 0.2), 0.0]], -1), (["s", "a"], [[-(f + 0.2), -0.25]], -1),
                 (["s", "d"], [[-(f + 0.2), 0.25]], -1)]
        for keys, pts, sign in cases:
            core = RobotCore(copy.deepcopy(ROBOT_DEFAULTS))
            dk = DriveKeys(speed=0.10)
            t = 1000.0
            for k in keys:
                dk.press(k, t)
            states = []
            for _ in range(int(6.0 / 0.05)):
                t += 0.05
                core.set_cmd_vel(*dk.twist(t), t)
                core.set_manual(t)
                core.points, core.scan_time = np.array(pts), t
                d = core.step(t)
                states.append(d.result.state)
            self.assertEqual(states[int(4.0 / 0.05)], HOLD, keys)
            self.assertEqual(states[-1], CREEP, keys)
            self.assertEqual(math.copysign(1, d.throttle), sign, keys)

    def test_steer_rate_limit(self):
        """ハンドルは 1 秒あたり max_steer_rate（1.5）までしか動かない（急にいっぱいまで切らない）"""
        core = RobotCore(copy.deepcopy(ROBOT_DEFAULTS))
        core.set_scan([float("inf")] * 360, -math.pi, 2 * math.pi / 360, 1000.0)
        t, steers = 1000.0, []
        for _ in range(20):                       # 1 秒（20Hz）
            t += 0.05
            core.set_cmd_vel(0.2, 2.0, t)          # いっぱいまで左に切る指令
            core.points, core.scan_time = np.empty((0, 2)), t
            steers.append(core.step(t).steer)
        self.assertEqual(steers, sorted(steers))
        self.assertAlmostEqual(steers[0], 0.0)    # 1 回目は時間 0 なので動かない
        self.assertAlmostEqual(steers[1], 0.075, places=3)   # 0.05 秒で 1.5 × 0.05
        self.assertAlmostEqual(steers[-1], 1.0)   # 0.67 秒でいっぱい
        c = copy.deepcopy(ROBOT_DEFAULTS)
        c["vehicle"]["max_steer_rate"] = 0.0      # 0 なら上限なし
        core = RobotCore(c)
        core.set_cmd_vel(0.2, 2.0, 1000.0)
        core.points, core.scan_time = np.empty((0, 2)), 1000.0
        self.assertAlmostEqual(core.step(1000.0).steer, 1.0)

    def test_reverse_scale(self):
        """後退は前進の reverse_scale（0.65）の速さ。いちばん遅い速さの引き上げより後でかける"""
        sm = SpeedModel({"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "reverse_scale": 0.65})
        fwd = sm.drive_thr(0.10)
        rev = sm.drive_thr(-0.10)
        self.assertAlmostEqual(fwd, sm.speed_to_thr(0.10))                     # 前進は変わらない
        self.assertAlmostEqual(sm.thr_to_speed(rev), -0.65 * sm.thr_to_speed(fwd))   # 後退は 65% の速さ
        self.assertAlmostEqual(rev, -0.087, places=3)
        self.assertAlmostEqual(SpeedModel({}).drive_thr(-0.2), SpeedModel({}).speed_to_thr(-0.2))   # 書かなければ今まで通り
        conv = CmdVelConverter({"wheelbase": 0.257, "max_steer_deg": 25.0}, sm)
        self.assertAlmostEqual(conv.convert(-0.10, 0.0)[1], rev)
        # ふつうの後退の強さ = ゆっくり進む強さ（robot.yaml と同じ値）
        self.assertAlmostEqual(abs(rev), ROBOT_DEFAULTS["safety"]["creep_throttle"], places=3)

    def test_creep_throttle_setting(self):
        """creep_throttle を書けばその強さ、0 なら creep_speed から計算した強さで、ゆっくり進む
        （ESP32 へ送るときは、いちばん弱いスロットル min_throttle より弱くしない。test_min_throttle.py）"""
        c = copy.deepcopy(ROBOT_DEFAULTS)
        c["safety"]["creep_throttle"] = 0.065
        self.assertAlmostEqual(RobotCore(c).guard.creep_thr, 0.065)
        c["safety"]["creep_throttle"] = 0.0
        core = RobotCore(c)
        self.assertAlmostEqual(core.guard.creep_thr, core.speed_model.speed_to_thr(c["safety"]["creep_speed"]))

    def test_slow_does_not_go_below_min_throttle(self):
        """一番遅い速さで走っているとき、減速の範囲に入ってもモーターが回らないほど弱めない（2026-12-10）。
        弱めると「回る→止まる」を繰り返す（特に後退は ESC の後退の手順が毎回入るのでガクガクする）"""
        core = RobotCore(copy.deepcopy(ROBOT_DEFAULTS))
        min_thr = core.speed_model.speed_to_thr(core.speed_model.min_speed)
        thr = core.speed_model.speed_to_thr(0.10)                     # 操作画面のふつうの速さ
        g = core.guard
        for sign in (1, -1):
            for d in (0.30, 0.40, 0.50):                              # 減速の範囲のいろいろな距離
                x = sign * (0.21 + d)
                r = g.evaluate(self.now, 0.0, sign * thr, self.now, np.array([[x, 0.0]]), self.now)
                self.assertEqual(r.state, SLOW, (sign, d))
                self.assertGreaterEqual(abs(r.throttle), min_thr - 1e-9, (sign, d))
                self.assertEqual(math.copysign(1, r.throttle), sign)
                self.assertLessEqual(abs(r.throttle), thr + 1e-9)
        fast = g.evaluate(self.now, 0.0, 0.5, self.now, np.array([[0.21 + 0.5, 0.0]]), self.now)
        self.assertEqual(fast.state, SLOW)
        self.assertLess(fast.throttle, 0.5)                           # 速いときは今まで通り弱める
        self.assertGreater(fast.throttle, min_thr)

    def approach(self, g, start, speed, until, thr=0.1, dt_scan=0.13):
        """物に speed [m/s] で近づいていく（LiDAR は 0.13 秒ごと、判断は 0.05 秒ごと）。最後の結果を返す"""
        c, t_scan, r = start, self.now, None
        while c > until:
            self.now += 0.05
            if self.now - t_scan >= dt_scan:
                t_scan = self.now
                c -= speed * dt_scan
            r = g.evaluate(self.now, 0.0, thr, self.now, np.array([[0.21 + c, 0.0]]), t_scan)
        return r, c

    def test_approach_speed_extends_stop_distance(self):
        """実際に速く近づいているなら、スロットルが小さくても早めに止まる（gain_mps が外れていても効く）"""
        g = SafetyGuard(guard_cfg())
        r, c = self.approach(g, 2.0, 1.0, 0.70)        # 1.0 m/s で近づく。0.70m の時点
        self.assertGreater(r.approach, 0.8)
        self.assertLess(r.approach, 1.2)
        self.assertEqual((r.state, r.throttle), (HOLD, 0.0))   # 0.22 + 1.0×0.25 + 1.0²/3 = 0.80m 以内なので止まる
        self.assertIn("近づく速さ", r.reason)
        c2 = guard_cfg()
        c2["approach_window_s"] = 0.0                  # 使わないと、スロットル 0.1 だけで決めるので止まらない
        g2 = SafetyGuard(c2)
        r2, _ = self.approach(g2, 2.0, 1.0, 0.70)
        self.assertNotEqual(r2.state, HOLD)

    def test_approach_speed_slow_or_still(self):
        """ゆっくり近づく・止まっている物なら、今まで通りの距離"""
        g = SafetyGuard(guard_cfg())
        r, _ = self.approach(g, 1.0, 0.05, 0.40)
        self.assertLess(r.approach, 0.1)
        self.assertNotEqual(r.state, HOLD)              # 0.40m は今までの止まる距離（0.255m）より遠い
        g = SafetyGuard(guard_cfg())
        for _ in range(20):
            self.now += 0.05
            r = g.evaluate(self.now, 0.0, 0.1, self.now, np.array([[0.21 + 0.5, 0.0]]), self.now)
        self.assertEqual(r.approach, 0.0)

    def test_approach_ignores_sudden_object(self):
        """物が急に現れた（距離がとんだ）ときは、大きな速さと間違えない"""
        g = SafetyGuard(guard_cfg())
        for i in range(10):
            self.now += 0.13
            g.evaluate(self.now, 0.0, 0.1, self.now, np.array([[0.21 + 3.0, 0.0]]), self.now)
        self.now += 0.13
        r = g.evaluate(self.now, 0.0, 0.1, self.now, np.array([[0.21 + 0.6, 0.0]]), self.now)
        self.assertEqual(r.approach, 0.0)
        self.assertNotEqual(r.state, HOLD)

    def test_curve_scale_shortens_distance(self):
        # まっすぐ: 停止距離 0.22+0.35*0.3=0.325 → 0.30 先の物で止まる
        pts = np.array([[0.21 + 0.30, 0.0]])
        self.assertEqual(self.ev(0.0, 0.3, pts).state, HOLD)
        # ハンドルいっぱい・curve_scale 0.6: 円弧の先 0.30m の物 → 0.325*0.6=0.195 より遠いので止まらない
        c = guard_cfg()
        c["curve_scale"] = 0.6
        c["corner_ahead"] = 0.0        # 斜め前の範囲は切って、curve_scale だけを見る（その物は斜め前の範囲にも入るため）
        g = SafetyGuard(c)
        R = 0.257 / math.tan(math.radians(25.0))
        ang = (0.21 + 0.30) / R
        p = np.array([[R * math.sin(ang), R - R * math.cos(ang)]])
        r_full = g.evaluate(self.now, 1.0, 0.3, self.now, p, self.now)
        self.assertNotEqual(r_full.state, HOLD)
        r_no_scale = self.g.evaluate(self.now, 1.0, 0.3, self.now, p, self.now)
        self.assertEqual(r_no_scale.state, HOLD)
        c["corner_ahead"] = 0.35       # 斜め前の範囲を入れると、curve_scale があっても止まる（近いので）
        self.assertEqual(SafetyGuard(c).evaluate(self.now, 1.0, 0.3, self.now, p, self.now).state, HOLD)

    def test_blocked_escalation(self):
        pts = np.array([[0.4, 0.0]])
        self.assertEqual(self.ev(0.0, 0.3, pts).state, HOLD)
        self.now += 16.0
        r = self.ev(0.0, 0.3, pts)
        self.assertEqual(r.state, BLOCKED)
        self.assertEqual(r.events[0]["code"], "BLOCKED")
        self.now += 0.1
        self.assertEqual(self.ev(0.0, 0.3, pts).events, [])

    def test_comm_lost_only_when_moving(self):
        pts = np.array([[3.0, 0.0]])
        # Nav2 がゴールで速度0を送ってから黙った → 正常（COMM_LOST にしない）
        r = self.ev(0.0, 0.0, pts, cmd_age=0.7, moving=False)
        self.assertEqual(r.state, NO_COMMAND)
        self.assertEqual(r.events, [])
        # 走れ、のまま途切れた → COMM_LOST
        g2 = SafetyGuard(guard_cfg())
        r = g2.evaluate(self.now, 0.0, 0.3, self.now - 0.7, pts, self.now, last_cmd_moving=True)
        self.assertEqual(r.events[0]["code"], "COMM_LOST")

    def test_lidar_and_estop(self):
        self.assertEqual(self.ev(0.0, 0.3, None).state, NO_LIDAR)
        self.g.latch_estop("WEB_ESTOP", "test")
        r = self.ev(0.5, 0.3, np.array([[3.0, 0.0]]))
        self.assertEqual((r.state, r.throttle, r.steer), (ESTOP, 0.0, 0.0))
        self.g.clear_estop()
        self.assertEqual(self.ev(0.0, 0.3, np.array([[3.0, 0.0]])).state, CLEAR)


class TestDriveModel(unittest.TestCase):
    def setUp(self):
        self.sm = SpeedModel({"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.12})
        self.conv = CmdVelConverter({"wheelbase": 0.257, "max_steer_deg": 25.0}, self.sm)

    def test_speed_inverse(self):
        for v in (0.15, 0.3, 0.6, -0.3):
            self.assertAlmostEqual(self.sm.thr_to_speed(self.sm.speed_to_thr(v)), v, places=6)
        self.assertAlmostEqual(self.sm.thr_to_speed(self.sm.speed_to_thr(0.05)), 0.12, places=6)  # 遅すぎは引き上げ

    def test_floor_speed_with_negative_deadband(self):
        """2026-12-18 の実機: 動き出したとたんに 0.9 m/s（deadband をマイナスにして表す）。スロットル 0 は止まる"""
        sm = SpeedModel({"deadband": -0.114, "gain_mps": 7.3, "min_speed": 0.91})
        self.assertEqual(sm.thr_to_speed(0.0), 0.0)
        self.assertAlmostEqual(sm.thr_to_speed(0.010), 0.905, places=3)
        self.assertAlmostEqual(sm.thr_to_speed(-0.087), -1.467, places=3)
        self.assertEqual(sm.speed_to_thr(0.0), 0.0)
        for v in (0.12, 0.4, -0.3):     # いちばん遅い速さより遅い指令は、0.91 m/s のスロットルに上げる（向きはそのまま）
            self.assertAlmostEqual(sm.speed_to_thr(v), math.copysign(-0.114 + 0.91 / 7.3, v), places=6)
        self.assertAlmostEqual(sm.thr_to_speed(sm.speed_to_thr(1.2)), 1.2, places=6)

    def test_robot_yaml_floor_passes_the_guard(self):
        """robot.yaml の min_speed で換算したスロットルが、安全ガードの「0.01 未満は止まれ」と min_throttle に掛からない"""
        import yaml
        root = yaml.safe_load((ROOT / "config" / "robot.yaml").read_text(encoding="utf-8"))["/**"]["ros__parameters"]
        smc = root["speed_model"]
        sm = SpeedModel(smc)
        thr = sm.speed_to_thr(0.05)
        self.assertGreaterEqual(thr, 0.01)
        self.assertGreaterEqual(thr, float(smc["min_throttle"]))

    def test_twist_to_steer(self):
        steer, thr = self.conv.convert(0.4, 0.0)
        self.assertAlmostEqual(steer, 0.0)
        self.assertGreater(thr, 0.0)
        # 半径 1m で左へ: ω = v / R
        steer, _ = self.conv.convert(0.4, 0.4)
        self.assertAlmostEqual(steer * math.radians(25.0), math.atan(0.257 / 1.0), places=6)
        # 後退しながら反時計回り → 舵は右（負）
        steer, thr = self.conv.convert(-0.3, 0.3)
        self.assertLess(steer, 0.0)
        self.assertLess(thr, 0.0)
        # その場旋回の指令 → ハンドルだけ切って止まる
        steer, thr = self.conv.convert(0.0, 1.0)
        self.assertEqual((steer, thr), (1.0, 0.0))
        # 曲がれる限界を超える → 1.0 で頭打ち
        self.assertEqual(self.conv.convert(0.2, 5.0)[0], 1.0)

    def test_odometry_straight_and_turn(self):
        odo = WheelOdometry({"wheelbase": 0.257, "max_steer_deg": 25.0}, self.sm, tau_s=0.0)
        thr = self.sm.speed_to_thr(0.5)
        for k in range(41):  # 2 秒（20Hz）
            odo.update({"ms": k * 50, "thr": thr, "steer": 0.0, "yaw_deg": 0.0, "imu_ok": True, "enc": -1}, k * 0.05)
        self.assertAlmostEqual(odo.state.x, 1.0, places=2)
        self.assertAlmostEqual(odo.state.y, 0.0, places=6)
        # IMU で 90 度回った分が向きに入る
        odo.reset()
        for k in range(21):
            odo.update({"ms": k * 50, "thr": thr, "steer": 0.5, "yaw_deg": 4.5 * k, "imu_ok": True, "enc": -1}, k * 0.05)
        self.assertAlmostEqual(math.degrees(odo.state.yaw), 90.0, places=4)
        self.assertGreater(odo.state.y, 0.2)
        # 間が空きすぎたら積算しない
        self.assertFalse(odo.update({"ms": 99999, "thr": thr, "steer": 0.0, "yaw_deg": 90.0}, 99.0))


class TestRobotCore(unittest.TestCase):
    def make(self, **over):
        return RobotCore(deep_merge(ROBOT_DEFAULTS, over))

    def test_drive_and_timeout(self):
        core = self.make()
        now = 100.0
        core.set_scan([math.inf] * 360, -math.pi, 2 * math.pi / 360, now)
        core.set_cmd_vel(0.4, 0.0, now)
        d = core.step(now + 0.05)
        self.assertEqual(d.kind, "drive")
        self.assertGreater(d.throttle, 0.0)
        # Nav2 が止まれ (0) を送って黙る → stop、COMM_LOST なし
        core.set_cmd_vel(0.0, 0.0, now + 0.1)
        core.set_scan([math.inf] * 360, -math.pi, 2 * math.pi / 360, now + 0.6)
        d = core.step(now + 0.7)
        self.assertEqual((d.kind, d.events), ("stop", []))

    def test_obstacle_in_front_stops(self):
        core = self.make()
        now = 10.0
        ranges = [math.inf] * 360
        ranges[180] = 0.35   # laser の 0 rad（= 前、yaw_deg 0）に 0.35m
        pts = core.set_scan(ranges, -math.pi, 2 * math.pi / 360, now)
        self.assertAlmostEqual(pts[0][0], 0.05 + 0.35, places=6)
        core.set_cmd_vel(0.4, 0.0, now)
        self.assertEqual(core.step(now).result.state, HOLD)

    def test_laser_yaw_mount(self):
        pts = scan_to_points([1.0], 0.0, 0.0, (0.0, 0.0, math.pi), 0.1, 8.0)   # 逆向きに付けた LiDAR の正面 = 車の後ろ
        self.assertAlmostEqual(pts[0][0], -1.0, places=6)

    def test_scan8(self):
        """Web のアラウンドビュー用の 8 方向。並びは [前, 左前, 左, 左後, 後, 右後, 右, 右前]、距離は車体の外形から [m]"""
        L, W = 0.42, 0.19
        pts = np.array([
            [0.21 + 0.30, 0.05],     # 前（少し左）→ 前、車体の前の面から 0.30m
            [0.0, 0.095 + 0.20],     # 真左 → 左、0.20m
            [0.0, -(0.095 + 0.50)],  # 真右 → 右、0.50m
            [-(0.21 + 1.00), 0.0],   # 真後ろ → 後、1.00m
            [0.21 + 0.40, 0.095 + 0.40],  # 左前 45° あたり → 左前
            [0.10, 0.0],             # 車体の中（自分の反射）→ 数えない
        ])
        s8 = scan8(pts, L, W)
        self.assertEqual(len(s8), 8)
        self.assertAlmostEqual(s8[0], 0.30)
        self.assertAlmostEqual(s8[2], 0.20)
        self.assertAlmostEqual(s8[6], 0.50)
        self.assertAlmostEqual(s8[4], 1.00)
        self.assertIsNotNone(s8[1])
        self.assertIsNone(s8[3])      # 左後には何もない
        self.assertIsNone(s8[7])

    def test_scan8_from_scan(self):
        core = self.make()
        now = 10.0
        self.assertIsNone(core.scan8(now))          # LiDAR のデータがまだ無い
        ranges = [math.inf] * 360
        ranges[180] = 0.35   # 前に 0.35m（LiDAR は車体中心から前に 0.05m）→ 車体の前の面から 0.19m
        core.set_scan(ranges, -math.pi, 2 * math.pi / 360, now)
        s8 = core.scan8(now + 0.2)
        self.assertAlmostEqual(s8[0], 0.19)
        self.assertEqual(sum(v is not None for v in s8), 1)
        self.assertIsNone(core.scan8(now + 5.0))     # データが古い



class TestSim(unittest.TestCase):
    def test_scan_sees_wall(self):
        w = SimWorld(str(MAP), start=(-4.0, -4.0, 0.0), seed=3)
        r, amin, inc = w.laser_scan((0.05, 0.0, 0.0), beams=360, noise=0.0, dropout=0.0)
        # 右 (-90°) の外壁（y = -5 の太さ 3px）→ 車の中心から 約 0.85m
        right = r[int(round((-math.pi / 2 - amin) / inc))]
        self.assertTrue(0.7 < right < 1.0, right)
        # 前方 (0°) の壁は遠い
        self.assertGreater(r[int(round((0 - amin) / inc))], 2.0)

    def test_drive_forward(self):
        w = SimWorld(str(MAP), start=(-4.0, -4.0, 0.0), seed=3)
        w.set_command(0.0, 0.3)
        for _ in range(100):
            w.step(0.02)
        x, y, th = w.pose()
        self.assertGreater(x, -3.8)
        self.assertAlmostEqual(y, -4.0, places=1)

    def test_accel_lag_and_floor_speed(self):
        """加速の遅れ accel_tau（実機 1.5 秒）と、動き出しの速さ（deadband がマイナス）。スロットル 0 では動かない"""
        w = SimWorld(str(MAP), start=(-4.0, -4.0, 0.0), seed=3, true_gain=7.3, deadband=-0.114, accel_tau=1.5,
                     stop_tau=0.25)
        for _ in range(50):
            w.step(0.02)
        self.assertEqual(w.v, 0.0)
        w.set_command(0.0, 0.010)
        for _ in range(75):              # 1.5 秒で、目指す 0.905 m/s の約 63%
            w.step(0.02)
        self.assertAlmostEqual(w.v, 0.905 * (1 - math.exp(-1.0)), delta=0.02)
        v0 = w.v
        w.set_command(0.0, 0.0)          # 止まるときは stop_tau（ESP32 のブレーキ）で、加速より早く落ちる
        for _ in range(13):              # 0.26 秒
            w.step(0.02)
        self.assertAlmostEqual(w.v, v0 * math.exp(-1.0), delta=0.03)


@unittest.skipUnless(sys.platform.startswith("linux"), "疑似端末(pty)を使うので Linux のみ")
class TestSerialDevicesWithPty(unittest.TestCase):
    """本物の代わりに疑似端末で ESP32 / LiDAR のふりをして、通信処理を確かめる。"""

    def test_esp32_link(self):
        import pty

        from agv_main.esp32_link import Esp32Link

        master, slave = pty.openpty()
        got_t, got_a = [], []
        link = Esp32Link(os.ttyname(slave), on_telemetry=got_t.append, on_alert=lambda c, t: got_a.append(c))
        link.start()
        t0 = time.time()
        while link.ser is None and time.time() - t0 < 3:
            time.sleep(0.05)
        time.sleep(0.1)
        body = "T,10,1234,0,7600,-1,-1,24,0,0,1"
        boot = f"$A,BOOT,1.0.0*{protocol.checksum('A,BOOT,1.0.0')}\n"
        os.write(master, f"noise\n{boot}${body}*{protocol.checksum(body)}\n".encode())
        time.sleep(0.5)
        link.send_drive(5, 0.5, -0.25)
        time.sleep(0.2)
        written = os.read(master, 4096).decode()
        link.stop()
        self.assertIn("BOOT", got_a)
        self.assertAlmostEqual(got_t[-1]["yaw_deg"], 12.34)
        self.assertIn("$D,5,500,-250*", written)


if __name__ == "__main__":
    unittest.main()
