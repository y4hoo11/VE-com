"""安全ガードの「止まる距離・減速を始める距離」の式（safety.guard_distances）のテスト。2026-12-18 から。
evaluate が同じ式で判断していること、式を外に出す前（2026-12-17 まで）と同じ値になることを確かめる。
marker_check はこの式で止める所を決める（測るときと運行で同じ決まりにするため）。

    cd edge_ai/ros2_ws/src/agv_main
    python3 -m pytest test/test_guard_distances.py -q
"""
from __future__ import annotations

import itertools
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.safety import CLEAR, HOLD, SLOW, SafetyGuard, guard_distances  # noqa: E402

# robot.yaml の safety（2026-12-18）
CFG = {"stop_distance": 0.45, "slow_distance": 1.2, "speed_gain": 0.8, "curve_scale": 0.6, "approach_window_s": 0.5,
       "approach_latency_s": 0.25, "brake_decel": 1.5, "robot_length": 0.45, "robot_width": 0.20, "wheelbase": 0.257,
       "max_steer_deg": 25.0, "corner_ahead": 0.0, "creep_after_s": 0.0}


def old_formula(g: SafetyGuard, throttle: float, steer: float, appr: float) -> tuple[float, float]:
    """式を外に出す前の evaluate の中身（2026-12-17 まで）そのまま"""
    k_curve = 1.0 - (1.0 - g.curve_scale) * abs(steer)
    stop_d = (g.stop_d + g.speed_gain * abs(throttle)) * k_curve
    slow_d = (g.slow_d + g.speed_gain * abs(throttle)) * k_curve
    if appr > 0.0:
        need = g.stop_d * k_curve + appr * g.approach_latency + appr * appr / (2.0 * max(0.1, g.brake_decel))
        if need > stop_d:
            slow_d = max(slow_d, need + (g.slow_d - g.stop_d) * k_curve)
            stop_d = need
    return stop_d, slow_d


@pytest.mark.parametrize("obstacle", [None, 0.60])
def test_same_as_before(obstacle):
    g = SafetyGuard(CFG)
    if obstacle:
        g.set_obstacle_distance(obstacle)      # Web の設定で変わったあとも同じ
    for thr, steer, appr in itertools.product([0.0, 0.093, 0.3, -0.5], [0.0, 0.4, -1.0], [0.0, 0.3, 1.0, 2.5]):
        stop_d, slow_d, _ = g.distances(thr, steer, appr)
        assert (stop_d, slow_d) == pytest.approx(old_formula(g, thr, steer, appr), abs=1e-12)
        assert guard_distances(g.params(), thr, steer, appr)[:2] == (stop_d, slow_d)


def test_params_follow_web_setting():
    g = SafetyGuard(CFG)
    g.set_obstacle_distance(0.60)
    p = g.params()
    assert (p["stop_distance"], round(p["slow_distance"], 2), p["half_length"]) == (0.60, 1.35, 0.225)


def test_example_one_metre_per_second():
    """2026-12-17 の実機: いちばん弱いスロットル（ラズパイは 0.093）で約 1 m/s。減速を始めるのは前端から約 1.78m"""
    stop_d, slow_d, _ = guard_distances(SafetyGuard(CFG).params(), 0.093, 0.0, 1.0)
    assert stop_d == pytest.approx(0.45 + 0.25 + 1.0 / 3.0)
    assert slow_d == pytest.approx(stop_d + 0.75)


def approach(g: SafetyGuard, t0: float, gap: float, speed: float, thr: float):
    """前端から gap [m] の壁に speed [m/s] で近づくところを、LiDAR 10Hz で 0.6 秒見せる。最後の evaluate の結果"""
    res = None
    for i in range(7):
        t = t0 + 0.1 * i
        d = gap + speed * (0.6 - 0.1 * i)
        pts = np.array([[g.half_length + d, 0.0]])
        res = g.evaluate(t, 0.0, thr, t, pts, t)
    return res


@pytest.mark.parametrize("speed", [0.0, 0.5, 1.0])
def test_evaluate_decides_with_the_same_distances(speed):
    """evaluate の CLEAR / SLOW / HOLD の境目が、distances() の値と同じ"""
    thr = 0.093
    for gap in np.arange(0.3, 2.6, 0.05):
        g = SafetyGuard(CFG)
        res = approach(g, 1000.0, float(gap), speed, thr)
        stop_d, slow_d, _ = g.distances(thr, 0.0, res.approach)
        want = HOLD if res.clearance <= stop_d else SLOW if res.clearance < slow_d else CLEAR
        assert res.state == want, (gap, res.clearance, stop_d, slow_d)
        if speed > 0 and gap < 2.0:
            assert res.approach == pytest.approx(speed, rel=1e-6)
