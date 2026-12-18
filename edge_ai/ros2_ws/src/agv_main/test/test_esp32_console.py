"""esp32_console の thr（スロットルをそのまま送る）のテスト。ESP32 は偽物。ROS はいらない。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_esp32_console.py -q
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main import protocol  # noqa: E402
from agv_main.esc_pulse import DEFAULTS  # noqa: E402
from agv_main.esp32_console import MAX_S, cmd_thr, drive_for, parse_thr_args, plan_lines, tel_line  # noqa: E402

CAR_RAW = {"thr_invert": "1", "max_thr": "200", "esc_deadband_us": "40", "esc_fwd_us": "350", "esc_rev_us": "500",
           "esc_neutral_us": "1500", "esc_mode": "0", "brake_ms": "150", "rev_arm_ms": "150", "us_stop_mm": "120"}
CAR = {k: int(CAR_RAW.get(k, v)) for k, v in DEFAULTS.items()}


class FakeEsp:
    """送ったものを電文のまま残す"""

    def __init__(self, raw=None, online=True):
        self.raw = CAR_RAW if raw is None else raw
        self.params: dict = {}
        self.online = online
        self.sent: list[bytes] = []

    def request_params(self):
        self.params.update(self.raw)

    def send_drive(self, seq, steer, throttle):
        self.sent.append(protocol.drive(seq, steer, throttle))

    def send_stop(self):
        self.sent.append(protocol.build("S"))


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def bodies(esp: FakeEsp) -> list[list[str]]:
    return [protocol.parse(b.decode()) for b in esp.sent]


class TestArgs(unittest.TestCase):
    def test_defaults(self):
        self.assertEqual(parse_thr_args(["93"]), (93, 2.0, 0))
        self.assertEqual(parse_thr_args(["-87", "3", "100"]), (-87, 3.0, 100))

    def test_bad(self):
        for args in ([], ["x"], ["0"], ["1001"], ["93", "6"], ["93", "0"], ["93", "1", "2000"]):
            with self.assertRaises(ValueError, msg=str(args)):
                parse_thr_args(args)
        self.assertEqual(MAX_S, 5.0)


class TestPlan(unittest.TestCase):
    def test_forward(self):
        text = "\n".join(plan_lines(93, 2.0, 0, CAR, CAR_RAW))
        self.assertIn("車の前進。パルス幅 約 1418 µs", text)
        self.assertIn("esc_rev_us（thr_invert 1 のため、車の前進はこちら） = 500", text)
        self.assertIn("max_thr 200‰ には当たりません", text)
        self.assertIn("us_stop_mm", text)

    def test_reverse_explains_brake_and_arm(self):
        text = "\n".join(plan_lines(-87, 2.0, 0, CAR, CAR_RAW))
        self.assertIn("車の後退。パルス幅 約 1566 µs", text)
        self.assertIn("esc_fwd_us（thr_invert 1 のため、車の後退はこちら） = 350", text)
        self.assertIn("brake_ms 150ms", text)
        self.assertIn("rev_arm_ms 150ms", text)

    def test_clipped(self):
        self.assertIn("max_thr 200‰ で切られて +200‰", "\n".join(plan_lines(300, 1.0, 0, CAR)))

    def test_tel_line(self):
        self.assertIn("+93‰（車の前進・約 1418 µs）", tel_line(0.5, {"thr": 0.093, "vbat": 7.9}, 93, CAR))
        self.assertIn("後退の準備", tel_line(0.1, {"thr": 0.0}, -87, CAR))
        self.assertIn("非常停止中", tel_line(0.1, {"thr": 0.0, "estop": True}, 93, CAR))


class TestDriveFor(unittest.TestCase):
    def test_sends_at_20hz_then_stops(self):
        esp, clk, out = FakeEsp(), FakeClock(), []
        why, peak = drive_for(esp, 93, 1.0, 0, {"thr": 0.093}, CAR, lambda: False, out.append, clk, clk.sleep)
        b = bodies(esp)
        drives = [x for x in b if x[0] == "D"]
        self.assertEqual(why, "時間切れ")
        self.assertEqual(peak, 93)
        self.assertTrue(19 <= len(drives) <= 21, len(drives))       # ESP32 の wd_ms（300ms）より十分短い間隔
        self.assertEqual(drives[0][2:], ["0", "93"])
        self.assertEqual([x[0] for x in b[-3:]], ["S", "S", "S"])   # 最後は必ず止める

    def test_enter_stops_immediately(self):
        esp, clk = FakeEsp(), FakeClock()
        calls = iter([False, False, True])
        why, _ = drive_for(esp, 93, 5.0, 0, {}, CAR, lambda: next(calls), [].append, clk, clk.sleep)
        self.assertEqual(why, "Enter で止めた")
        self.assertEqual(sum(1 for x in bodies(esp) if x[0] == "D"), 2)
        self.assertEqual(bodies(esp)[-1][0], "S")

    def test_ctrl_c_still_stops(self):
        esp, clk = FakeEsp(), FakeClock()

        def boom():
            if clk.t > 0.2:
                raise KeyboardInterrupt
            return False

        why, _ = drive_for(esp, -87, 5.0, 0, {}, CAR, boom, [].append, clk, clk.sleep)
        self.assertEqual(why, "Ctrl+C で止めた")
        self.assertEqual(bodies(esp)[-1][0], "S")


class TestCmdThr(unittest.TestCase):
    def run_cmd(self, args, answer="", esp=None, last=None):
        esp = esp or FakeEsp()
        out: list[str] = []
        cmd_thr(esp, args, {} if last is None else last, ask=lambda _: answer, out=out.append,
                stop_requested=lambda: True, params_wait_s=0.0)
        return esp, "\n".join(out)

    def test_asks_and_runs(self):
        esp, text = self.run_cmd(["93"])
        self.assertIn("1418 µs", text)
        self.assertIn("浮かせて", text)
        self.assertEqual(bodies(esp)[-1][0], "S")

    def test_cancel_sends_nothing(self):
        esp, text = self.run_cmd(["93"], answer="n")
        self.assertIn("中止", text)
        self.assertEqual(esp.sent, [])

    def test_no_params_sends_nothing(self):
        esp, text = self.run_cmd(["93"], esp=FakeEsp(raw={}))
        self.assertIn("パラメータが読めません", text)
        self.assertEqual(esp.sent, [])

    def test_offline_or_estop_sends_nothing(self):
        esp, _ = self.run_cmd(["93"], esp=FakeEsp(online=False))
        self.assertEqual(esp.sent, [])
        esp, text = self.run_cmd(["93"], last={"estop": True})
        self.assertIn("非常停止中", text)
        self.assertEqual(esp.sent, [])


if __name__ == "__main__":
    unittest.main()
