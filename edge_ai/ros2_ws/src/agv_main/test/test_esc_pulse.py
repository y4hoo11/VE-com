"""スロットル（‰）→ ESC のパルス幅（esc_pulse.py）のテスト。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_esc_pulse.py -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.esc_pulse import DEFAULTS, brake_us, explain, parse_params, thr_to_us  # noqa: E402

# 実機の値（2026-12-18）
CAR = dict(DEFAULTS, thr_invert=1, max_thr=200, esc_deadband_us=40, esc_fwd_us=350, esc_rev_us=500, esc_neutral_us=1500)

# (送る ‰, パルス µs)。ファームウェアのテスト esp32_firmware/test_host/test_main.cpp の testPulseTable と同じ表。
#   片方を変えたら、もう片方も合わせる（両方が同じ答えになることで、計算が drive.cpp と同じだと分かる）
PULSE_TABLE = [(93, 1418), (-87, 1566), (200, 1368), (300, 1368), (-300, 1602), (1, 1460)]


class TestPulse(unittest.TestCase):
    def test_table_same_as_firmware(self):
        for thr, us in PULSE_TABLE:
            self.assertEqual(explain(thr, CAR).us, us, f"thr {thr}")

    def test_forward_93(self):
        """前進 93‰: 1500 − (40 + 93 × (500 − 40) / 1000) = 1417.2 → ESP32 は整数で切り捨てて 1418"""
        o = explain(93, CAR)
        self.assertEqual((o.us, o.direction, o.param, o.clipped), (1418, "前進", "esc_rev_us", False))
        self.assertEqual(o.param_text(), "esc_rev_us（thr_invert 1 のため、車の前進はこちら）")

    def test_reverse_87(self):
        """後退 87‰: 1500 + 40 + 87 × (350 − 40) / 1000 = 1566.97 → 1566"""
        o = explain(-87, CAR)
        self.assertEqual((o.us, o.direction, o.param), (1566, "後退", "esc_fwd_us"))
        self.assertIn("車の後退はこちら", o.param_text())

    def test_max_thr_clips(self):
        o = explain(300, CAR)
        self.assertTrue(o.clipped)
        self.assertEqual(o.pm, 200)

    def test_no_invert(self):
        p = dict(CAR, thr_invert=0)
        o = explain(93, p)
        # 1500 + 40 + 93 × 310 / 1000（28.83 → 28）
        self.assertEqual((o.us, o.param, o.param_text()), (1568, "esc_fwd_us", "esc_fwd_us"))

    def test_stop_and_no_reverse(self):
        self.assertEqual(explain(0, CAR).us, 1500)
        o = explain(-100, dict(CAR, esc_mode=2))
        self.assertEqual((o.pm, o.us, o.direction, o.clipped), (0, 1500, "止まる", True))

    def test_c_division_truncates_toward_zero(self):
        """幅が deadband より小さい（設定のまちがい）ときも、C と同じく 0 に向けて切り捨てる"""
        p = dict(CAR, thr_invert=0, esc_fwd_us=30)
        self.assertEqual(thr_to_us(15, p), 1500 + 40 + 0)   # 15 × (−10) / 1000 = −0.15 → 0

    def test_limits_900_2100(self):
        p = dict(CAR, thr_invert=0, esc_fwd_us=900, max_thr=1000)
        self.assertEqual(thr_to_us(1000, p), 2100)

    def test_brake(self):
        self.assertEqual(brake_us(CAR), 1602)   # max_thr 200 の強さ。thr_invert 1 なので車の後退側（1500 より大きい）


class TestParseParams(unittest.TestCase):
    def test_strings_from_esp32(self):
        raw = {"esc_neutral_us": "1500", "esc_fwd_us": "350", "esc_rev_us": "500", "esc_deadband_us": "40",
               "thr_invert": "1", "max_thr": "200", "steer_center_us": "1530"}
        p = parse_params(raw)
        self.assertEqual((p["thr_invert"], p["esc_fwd_us"], p["max_thr"], p["brake_ms"]), (1, 350, 200, 150))

    def test_not_read_yet(self):
        self.assertIsNone(parse_params({}))
        self.assertIsNone(parse_params(None))
        self.assertIsNone(parse_params({"esc_fwd_us": "350", "thr_invert": "1"}))   # 読んでいる途中


if __name__ == "__main__":
    unittest.main()
