"""ウィンドウ操縦の判定テスト（ROS・tkinter なしで動く）:  python3 agv_main/test/test_drive_window.py"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from agv_main.drive_model import CmdVelConverter, SpeedModel  # noqa: E402
from agv_main.drive_window import DriveKeys  # noqa: E402
from agv_main.wasd_teleop import REVERSE_GAIN, STEER_LIMIT, STEER_TAP  # noqa: E402

conv = CmdVelConverter({"wheelbase": 0.257, "max_steer_deg": 25.0}, SpeedModel({}))


def run(st, t0, t1):
    t, res = t0, None
    while t <= t1 + 1e-9:
        res = st.twist(t)
        t = round(t + 0.05, 3)
    return res


def test_only_while_pressed():
    st = DriveKeys(speed=0.1)
    assert st.twist(0.0) == (0.0, 0.0)
    st.press("w", 0.0)
    assert st.twist(0.05)[0] == 0.1
    st.release("w", 1.0)
    assert st.twist(1.0)[0] == 0.0          # 離したらすぐ止まる


def test_w_plus_a_then_release_a_keeps_driving():
    st = DriveKeys(speed=0.1)
    st.press("w", 0.0)
    st.press("a", 0.0)
    assert math.isclose(st.steer, STEER_TAP)   # 押した瞬間にちょい切り
    v, w = run(st, 0.0, 1.0)
    s, t = conv.convert(v, w)
    assert t > 0 and math.isclose(s, STEER_LIMIT, abs_tol=1e-6)   # 少しずつ 60% まで
    st.release("a", 1.0)
    v, w = run(st, 1.05, 2.0)
    assert v == 0.1 and st.steer == 0.0     # A を離しても走り続け、ハンドルはまっすぐに戻る
    st.release("w", 2.0)
    assert st.twist(2.05)[0] == 0.0


def test_shift_full_and_reverse():
    st = DriveKeys(speed=0.1)
    st.press("shift", 0.0)
    st.press("s", 0.0)
    st.press("d", 0.0)
    v, w = run(st, 0.0, 2.0)
    s, t = conv.convert(v, w)
    assert math.isclose(v, -0.1 * REVERSE_GAIN) and math.isclose(v, -0.1) and t < 0   # 後退も前進と同じ速さ
    assert math.isclose(s, -1.0, abs_tol=1e-6)   # 後退でも D = タイヤは右、Shift でいっぱい


def test_space_holds_until_repressed():
    st = DriveKeys(speed=0.1)
    st.press("w", 0.0)
    st.space()
    assert st.twist(0.1)[0] == 0.0
    st.release("w", 0.2)
    st.press("w", 0.3)
    assert st.twist(0.35)[0] == 0.1


def test_both_steer_keys_latest_wins_and_focus_out_stops():
    st = DriveKeys(speed=0.1)
    st.press("w", 0.0)
    st.press("a", 0.0)
    st.press("d", 0.1)
    run(st, 0.0, 1.5)
    assert st.steer < 0                       # 後から押した D
    st.release_all()                          # ウィンドウから離れた
    assert st.twist(1.6)[0] == 0.0


if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("OK", name)
            n += 1
    print(f"すべて成功（{n} 件）")
