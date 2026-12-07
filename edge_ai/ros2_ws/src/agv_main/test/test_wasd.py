"""WASD 操作の判定テスト（ROS なしで動く）:  python3 agv_main/test/test_wasd.py"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from agv_main.drive_model import CmdVelConverter, SpeedModel  # noqa: E402
from agv_main.wasd_teleop import (  # noqa: E402
    HOLD_S, REPEAT_HOLD_S, REVERSE_GAIN, SPEED_MAX, SPEED_MIN, STEER_LIMIT, STEER_TAP, WasdState)

VEH = {"wheelbase": 0.257, "max_steer_deg": 25.0}
conv = CmdVelConverter(VEH, SpeedModel({}))


def steer_thr(st, now):
    v, w = st.twist(now)
    return conv.convert(v, w)


def hold_key(st, key, t0, t1, every=0.03, out=None):
    """t0〜t1 の間、キーを押しっぱなし（くり返し every 秒）にしながら 20Hz で twist を呼ぶ。最後の (steer, thr) を返す"""
    t, next_key, res = t0, t0, None
    while t <= t1 + 1e-9:
        if t >= next_key - 1e-9:
            st.key(key, t)
            next_key = t + (0.5 if t == t0 else every)   # 最初のくり返しまで 0.5 秒
        res = steer_thr(st, t)
        if out is not None:
            out.append(res)
        t = round(t + 0.05, 3)
    return res


def test_forward_and_release():
    st = WasdState(speed=0.15, cruise=False)
    st.key("w", 0.0)
    v, w = st.twist(0.1)
    assert v == 0.15 and w == 0.0
    assert st.twist(HOLD_S + 0.01)[0] == 0.0   # 押し始めだけなら 0.6 秒で止まる


def test_release_after_repeat_stops_quickly():
    st = WasdState(speed=0.15, cruise=False)
    hold_key(st, "w", 0.0, 1.5)
    assert st.twist(1.5)[0] > 0
    assert st.twist(1.5 + REPEAT_HOLD_S + 0.06)[0] == 0.0   # くり返し中に離したら 0.15 秒ほどで止まる


def test_tap_is_small_and_hold_ramps_to_limit():
    st = WasdState(speed=0.15, cruise=False)
    st.key("a", 0.0)                              # 1 回押し → 10% だけ
    st.twist(0.05)
    assert math.isclose(st.steer, STEER_TAP)
    for i in range(20):                           # 離すとまっすぐに戻る
        st.twist(0.7 + 0.05 * i)
    assert st.steer == 0.0
    hist = []
    hold_key(st, "a", 2.0, 4.0, out=hist)         # 押しっぱなし → 少しずつ 60% まで
    assert math.isclose(st.steer, STEER_LIMIT)
    hold_key(st, "A", 4.05, 5.5)                  # Shift でいっぱいまで
    assert math.isclose(st.steer, 1.0)
    st.key("d", 5.6)                              # 反対を押したら、まずまっすぐ → 右へ 10%
    assert math.isclose(st.steer, -STEER_TAP)


def test_turn_while_driving_keeps_moving():
    st = WasdState(speed=0.15, cruise=False)
    hold_key(st, "w", 0.0, 1.0)
    s, t = hold_key(st, "a", 1.05, 2.5)           # W の繰り返しが止まっても A で走り続ける
    assert t > 0 and math.isclose(s, STEER_LIMIT, abs_tol=1e-6)


def test_reverse_left_means_wheels_left():
    st = WasdState(speed=0.15, cruise=False)
    hold_key(st, "s", 0.0, 1.0)
    s, t = hold_key(st, "a", 1.05, 2.5)
    assert t < 0 and s > 0.5    # 後退でも A = タイヤは左


def test_steer_only_when_stopped_is_proportional():
    st = WasdState(cruise=False)
    hold_key(st, "d", 0.0, 2.0)
    s, t = steer_thr(st, 2.0)
    assert t == 0.0 and math.isclose(s, -STEER_LIMIT, abs_tol=1e-6)   # 止まっていても 60% まで（いっぱいにならない）


def test_space_stops_but_keeps_steering():
    st = WasdState(speed=0.15, cruise=False)
    hold_key(st, "w", 0.0, 1.0)
    st.key(" ", 1.0)
    assert st.twist(1.05)[0] == 0.0
    s, t = hold_key(st, "a", 1.1, 2.5)
    assert t == 0.0 and s > 0.5     # 止まったあとも A でハンドルは切れる


def test_cruise_keeps_driving_while_steering():
    st = WasdState(speed=0.12, cruise=True)
    st.key("w", 0.0)                              # 1 回押すだけで走り続ける
    assert st.twist(5.0)[0] == 0.12
    s, t = hold_key(st, "a", 5.05, 6.0)           # ハンドルを切って
    assert t > 0 and s > 0.5
    for i in range(20):                           # A を離しても走り続け、ハンドルはまっすぐに戻る
        v, w = st.twist(6.7 + 0.05 * i)
    assert v == 0.12 and st.steer == 0.0
    st.key(" ", 8.0)                              # スペースで止まる
    assert st.twist(8.05)[0] == 0.0


def test_cruise_s_stops_then_reverses_faster():
    st = WasdState(speed=0.12, cruise=True)
    st.key("w", 0.0)
    st.key("s", 1.0)                              # 前進中の S → 止まる
    assert st.twist(1.05)[0] == 0.0
    st.key("s", 2.0)                              # もう一度 S → 後退（前進と同じ速さ）
    v, _ = st.twist(2.05)
    assert math.isclose(v, -0.12 * REVERSE_GAIN)
    assert math.isclose(v, -0.12)
    st.key("w", 3.0)                              # 後退中の W → まず止まる
    assert st.twist(3.05)[0] == 0.0


def test_hold_is_default_and_q_e_turn_while_driving():
    st = WasdState(speed=0.12)                    # 初期値は「押している間だけ」
    assert not st.cruise
    s, t = hold_key(st, "q", 0.0, 1.5)            # Q 押しっぱなし: 左に曲がりながら前進
    assert t > 0 and math.isclose(s, STEER_LIMIT)
    s, t = hold_key(st, "w", 1.55, 3.0)           # W に押しかえ: 走り続けて、ハンドルはまっすぐに戻る
    assert t > 0 and st.steer == 0.0
    s, t = hold_key(st, "c", 3.05, 4.5)           # C: 右に曲がりながら後退
    assert t < 0 and s < -0.5
    assert st.twist(4.5 + HOLD_S + 0.01)[0] == 0.0   # 離すと止まる
    st.key("E", 6.0)                              # Shift+E: 右いっぱいまで切れる上限
    assert st.drive_dir == 1


def test_speed_limits_and_quit():
    st = WasdState()
    for _ in range(50):
        st.key("+", 0.3)
    assert st.speed == SPEED_MAX
    for _ in range(50):
        st.key("-", 0.3)
    assert st.speed == SPEED_MIN
    st.key("x", 0.4)
    assert st.quit


if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("OK", name)
            n += 1
    print(f"すべて成功（{n} 件）")
