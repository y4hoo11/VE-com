"""marker_check が安全ガードと同じ式で止める所を決める計算（marker_guard.py）・ブレーキの回（marker_fit.brake_fit）・
まとめの「測るときと運行のずれ」（marker_report.consistency_lines）のテスト。2026-12-18 から。ROS もカメラもいらない。

    cd edge_ai/ros2_ws/src/agv_vision
    python3 -m pytest test/test_marker_guard.py -q -s     # -s で、出てくる文の例が見える
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agv_main"))

from agv_vision.marker_fit import PoseSample, brake_fit, brake_still, is_stalled  # noqa: E402
from agv_vision.marker_guard import (GUARD_DEFAULTS, approach_speed, expected_speed, front_gap, guard_hit_before,  # noqa: E402
                                     guard_params, marker_x_at, plan_stop, plan_text, robot_yaml_values, run_plan, start_problem,
                                     UNKNOWN_SPEED)
from agv_vision.marker_report import analyze, recommend_brake, report_dir, save_run, speed_evidence  # noqa: E402
from test_marker_report import CFG  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "marker_runs_20261217"
MC = {"guard_margin": 0.10, "guard_lookahead_s": 0.3, "stop_min": 1.0, "min_start": 2.7, "accel_s": 0.7, "measure_s": 0.8,
      "brake_min_decel": 0.5, "brake_max_latency_s": 0.5}
CAM_X = 0.215
P = dict(GUARD_DEFAULTS)


def approach_run(v: float, x0: float = 3.3, seconds: float = 2.0, hz: float = 5.0) -> list[PoseSample]:
    return [PoseSample(100.0 + i / hz, x0 - v * i / hz, 0.0) for i in range(int(seconds * hz) + 1)]


class TestDistanceBase:
    def test_front_gap(self):
        """カメラは中心から前へ 0.215m、前端は 0.225m → 前端から壁まで = マーカーまで − 0.01m"""
        assert front_gap(2.0, CAM_X, 0.225) == pytest.approx(1.99)
        assert marker_x_at(front_gap(2.0, CAM_X, 0.225), CAM_X, 0.225) == pytest.approx(2.0)

    def test_robot_yaml_is_read(self):
        p, ac, src = robot_yaml_values()
        assert p["stop_distance"] == 0.45 and p["half_length"] == 0.225 and ac["scale_max"] == 4.0
        assert "robot.yaml" in src

    def test_live_values_win(self):
        p = guard_params({"stop_distance": 0.45}, 0.45, {"stop_distance": 0.60, "slow_distance": 1.35})
        assert (p["stop_distance"], p["slow_distance"], p["half_length"]) == (0.60, 1.35, 0.225)


class TestPlan:
    def test_approach_speed(self):
        assert approach_speed(approach_run(1.0), 0.5) == pytest.approx(1.0)
        assert approach_speed(approach_run(1.0)[:1], 0.5) == 0.0

    def test_stop_before_guard_slows(self):
        """1 m/s・スロットル 0.093: ガードは前端から 1.78m で減速を始める → その 0.1m + 0.3 秒ぶん手前（マーカーまで 2.19m）"""
        plan = plan_stop(P, 0.093, 1.0, CAM_X, 0.10, 0.3)
        assert plan.slow_d == pytest.approx(1.7833, abs=1e-3)
        assert plan.stop_gap == pytest.approx(plan.slow_d + 0.4)
        assert plan.stop_x == pytest.approx(plan.stop_gap + 0.01)

    def test_slow_car_uses_floor(self):
        plan = plan_stop(P, 0.093, 0.0, CAM_X, 0.10, 0.3, floor_x=1.0)
        assert plan.stop_x == pytest.approx(1.2 + 0.8 * 0.093 + 0.1 + 0.01)

    def test_brake_room(self):
        """ブレーキの回: ブレーキが 0.5 m/s²・遅れ 0.5 秒でも壁まで 0.45m 残る所。1.5 m/s では、ガードの減速より遠い"""
        x_s, _, _ = run_plan(P, "straight", 0.093, 1.5, CAM_X, MC)
        x_b, _, _ = run_plan(P, "brake", 0.093, 1.5, CAM_X, MC)
        assert x_b == pytest.approx(0.45 + 0.75 + 2.25 + 0.01) and x_b > x_s

    def test_start_needed_and_look_text(self, capsys):
        x, need, plan = run_plan(P, "straight", 0.093, 0.8, CAM_X, MC)
        assert need == pytest.approx(x + 0.8 * (0.35 + 0.8 + 0.2))
        line = plan_text(x, need, plan, "今日測った速さ")
        assert start_problem(need + 0.01, x, need, plan, "今日測った速さ", 3.5, MC) is None
        msg = start_problem(2.5, x, need, plan, "今日測った速さ", 3.5, MC)
        assert f"{need:.2f}m 以上離す" in msg
        # 2026-12-17 の実機（いちばん弱いスロットルで 1.05 m/s）: マーカーが使える 3.5m より遠くから走らないと測れない
        x2, need2, plan2 = run_plan(P, "straight", 0.093, 1.05, CAM_X, MC)
        line2 = plan_text(x2, need2, plan2, "今日測った速さ")
        far = start_problem(3.4, x2, need2, plan2, "今日測った速さ", 3.5, MC)
        assert need2 > 3.5 and "3.5m より遠い" in far
        with capsys.disabled():
            print("\n[look の例 0.8 m/s] 止める所（まっすぐ・スロットル 0.100）: " + line)
            print("[look の例 0.8 m/s] まっすぐの回: 走れない（" + msg + "）")
            print("[look の例 1.05 m/s] 止める所（まっすぐ・スロットル 0.100）: " + line2)
            print("[look の例 1.05 m/s] まっすぐの回: 走れない（" + far + "）")

    def test_expected_speed(self):
        assert expected_speed(0.08, 0.093, [(0.093, 1.05), (0.10, 1.2)], "2026-12-17") == (1.05, "2026-12-17 の実機の記録（同じスロットル）")
        assert expected_speed(0.08, 0.093, []) == (0.08, UNKNOWN_SPEED)
        v, src = expected_speed(0.08, 0.093, [(0.13, 1.6), (0.16, 2.4)])
        assert v == 1.6 and "もっと強いスロットル" in src


def brake_samples(v0=1.0, delay=0.15, decel=2.0, t_stop=1.8, hz=5.0, noise=0.005, seed=3) -> list[PoseSample]:
    """カメラ 5 枚/秒。0.5 秒で v0 まで加速 → t_stop に止める指令 → delay 秒そのまま → decel で止まる → 止まったまま"""
    rng = np.random.default_rng(seed)
    dt = 0.001
    n = int((t_stop + delay + v0 / decel + 1.0) / dt)
    s = np.zeros(n + 1)
    v = 0.0
    for i in range(n):
        t = i * dt
        v = min(v0, v0 * t / 0.5) if t < t_stop + delay else max(0.0, v - decel * dt)
        s[i + 1] = s[i] + v * dt
    step = int(round(1.0 / hz / dt))
    return [PoseSample(100.0 + i * dt, 3.4 - s[i] + rng.normal(0, noise), 0.01 + rng.normal(0, noise))
            for i in range(0, n + 1, step)]


def brake_run(**kw) -> dict:
    samples = brake_samples(**kw)
    t_stop = 100.0 + kw.get("t_stop", 1.8)
    # カメラの時計とこの PC の時計は 5 秒ずれていて、画像が届くのに 0.04〜0.08 秒かかる
    recv = [s.t + 5.0 + 0.04 + 0.04 * (i % 2) for i, s in enumerate(samples)]
    cfg = dict(CFG, safety=dict(P), guard_source="ラズパイの安全ガードが今使っている値", autocal={"scale_min": 0.3, "scale_max": 4.0})
    return {"kind": "brake", "throttle": 0.10, "steer": 0.0, "why": "止める指令のあと、止まるまで記録した",
            "samples": [[s.t, s.x, s.y] for s in samples], "recv": recv, "stop_sent": t_stop + 5.04,
            "drive": [[0.093, 0.0]] * 3, "cfg": cfg}


class TestBrake:
    def test_fit(self):
        samples = brake_samples(noise=0.0)
        b = brake_fit(samples, 101.8)
        assert b.speed == pytest.approx(1.0, abs=0.01)
        assert b.delay == pytest.approx(0.15, abs=0.05)
        assert b.decel == pytest.approx(2.0, rel=0.1)
        assert b.distance == pytest.approx(0.15 + 0.25, abs=0.02) and b.settled

    def test_fit_with_noise(self):
        b = brake_fit(brake_samples(), 101.8)
        assert b.speed == pytest.approx(1.0, abs=0.05)
        assert b.distance == pytest.approx(0.40, abs=0.03)
        assert b.decel == pytest.approx(2.0, rel=0.3)

    def test_too_few(self):
        assert brake_fit(brake_samples()[:10], 101.8) is None

    def test_analyze_and_recommend(self, capsys):
        r = analyze(brake_run())
        assert r.kind == "brake" and r.ok and r.brake is not None
        assert "遅れ" in r.message and "減速" in r.message
        lat, dec, why_lat, why_dec = recommend_brake([r.brake])
        assert lat >= r.brake.delay + 0.13 and lat == pytest.approx(round(lat / 0.05) * 0.05)
        assert dec <= 0.8 * min(r.brake.decel, r.brake.decel_from_dist) + 1e-9
        with capsys.disabled():
            print("\n[ブレーキの回の例] " + r.message)
            print(f"[おすすめの例] safety.approach_latency_s: {lat:.2f}   # {why_lat}")
            print(f"[おすすめの例] safety.brake_decel: {dec:.1f}          # {why_dec}")

    def test_not_settled_is_shown(self):
        run = brake_run()
        stop = run["stop_sent"] - 5.04
        keep = [s for s in run["samples"] if s[0] <= stop + 0.65]
        run["samples"], run["recv"] = keep, run["recv"][:len(keep)]
        assert "止まりきる前に記録が終わった" in analyze(run).message

    def test_report_uses_brake(self, tmp_path):
        save_run(tmp_path, brake_run())
        text = "\n".join(report_dir(tmp_path))
        assert "safety.approach_latency_s:" in text and "safety.brake_decel:" in text
        assert "ブレーキは測った値" in text


class TestRealRuns:
    """2026-12-17 の実機の 3 回（いちばん弱いスロットルで約 1 m/s。1 回目は安全ガードが減速させた）"""

    def test_guard_run_is_kept_and_explained(self):
        run = json.loads((FIX / "080909_straight_+0.10.json").read_text(encoding="utf-8"))
        r = analyze(run)
        assert r.ok and r.guard_hit and r.speed == pytest.approx(1.03, abs=0.05)    # データは捨てない
        assert "安全ガード: 最後の画像で" in r.message and "減速を始めるのは" in r.message

    def test_consistency_section(self, tmp_path, capsys):
        for p in FIX.glob("*.json"):
            shutil.copy(p, tmp_path / p.name)
        lines = report_dir(tmp_path)
        text = "\n".join(lines)
        sec = text[text.index("=== 測るときと運行のずれ"):]
        assert "要確認 速さ（いちばん遅い）" in sec
        assert "要確認 自動補正" in sec and "範囲の外" in sec
        assert "要確認 /odom" in sec
        assert "ブレーキはまだ測っていない" in sec
        with capsys.disabled():
            print("\n[2026-12-17 の 3 回の report]\n" + text)


class TestReviewFixes:
    """2026-12-18 のレビューの指摘"""

    def test_guard_hit_brake_is_shown_but_not_used(self, tmp_path):
        """安全ガードが先に減速したブレーキの回: 回は見せるが、approach_latency_s・brake_decel には使わない"""
        run = brake_run()
        run["why"] = "安全ガードが SLOW になった（前方障害物で減速 1.70m）。止める指令のあと、止まるまで記録した"
        save_run(tmp_path, run)
        text = "\n".join(report_dir(tmp_path))
        assert "ブレーキ  " in text and "安全ガードが先に減速したので、止める指令からのブレーキの値には使っていない" in text
        assert "安全ガード: 最後の画像で" in text
        assert "safety.brake_decel:" not in text and "おすすめは出さない" in text
        assert not analyze(run).brake_ok

    def test_window_zero_mirrors_the_guard(self, tmp_path):
        """approach_window_s が 0 なら、本物のガードは近づく速さを使わない → 止まる距離が短くなり、ぶつかると出る"""
        p0 = dict(P, approach_window_s=0.0)
        assert plan_stop(p0, 0.093, 1.0, CAM_X, 0.0, 0.0).slow_d == pytest.approx(1.2 + 0.8 * 0.093)
        for f in FIX.glob("*.json"):
            run = json.loads(f.read_text(encoding="utf-8"))
            run["cfg"]["safety"] = p0
            (tmp_path / f.name).write_text(json.dumps(run), encoding="utf-8")
        text = "\n".join(report_dir(tmp_path))
        line = next(s for s in text.splitlines() if "止まる距離（いちばん遅い" in s)
        assert line.startswith("  要確認") and "approach_window_s が 0" in line and "ぶつかる" in line
        assert "前端から 0.52m で止め" in line

    def test_edge_of_grid_is_flagged(self, tmp_path):
        b = brake_fit(brake_samples(delay=0.0, noise=0.0), 101.8)
        assert b.edge and "遅れ" in b.edge and not b.usable
        b = brake_fit(brake_samples(decel=0.1, noise=0.0), 101.8)
        assert "減速" in b.edge and not b.usable
        run = brake_run(decel=0.1)
        r = analyze(run)
        assert "範囲の端" in r.message and not r.brake_ok
        save_run(tmp_path, run)
        text = "\n".join(report_dir(tmp_path))
        assert "ブレーキの値には使っていない" in text and "safety.brake_decel:" not in text

    def test_still_with_jittered_5fps(self):
        """5 枚/秒で画像の間が ±0.04 秒ぶれても、止まっていれば止まったと分かる（0.6 秒だと 3 枚しか入らないことがある）"""
        rng = np.random.default_rng(5)
        t = 100.0 + np.cumsum(0.2 + rng.uniform(-0.04, 0.04, 12))
        still = [PoseSample(float(ti), 2.0 + rng.normal(0, 0.003), 0.0) for ti in t]
        moving = [PoseSample(float(ti), 2.0 - 0.3 * (ti - t[0]), 0.0) for ti in t]
        assert brake_still(still, 0.6, 0.03)
        assert not brake_still(moving, 0.6, 0.03)
        # 前のやり方（0.6 秒の窓に 4 枚要る）では、止まっているのに見落とすことがある
        assert not all(is_stalled(still[:k], 0.6, 0.03) for k in range(5, len(still) + 1))
        assert all(brake_still(still[:k], 0.6, 0.03) for k in range(6, len(still) + 1))

    def test_guard_state_arriving_late(self):
        """止める指令の直前にガードが減速させ、その知らせが止める指令のあとに届いても見落とさない"""
        log = [[10.0, "CLEAR", ""], [10.95, "CLEAR", ""], [11.2, "SLOW", "前方障害物で減速 1.70m"]]
        hit, how = guard_hit_before(log, 11.0)
        assert hit and "0.3 秒後まで" in how
        assert not guard_hit_before([[10.0, "CLEAR", ""], [11.5, "SLOW", ""]], 11.0)[0]
        assert guard_hit_before([[10.0, "HOLD", ""]], None)[0]


def guard_slowed_run(slow_after: float, slow_for: float, v_fast: float = 1.0, v_slow: float = 0.7) -> dict:
    """スロットル 0.100 で v_fast、slow_after 秒で安全ガードが 0.093 に下げて v_slow（0.3 秒で変わる）。カメラ 5 枚/秒。
    ラズパイが出したスロットルは agv/safety（6 つ目）と robot_info の drive.thrOut に、受け取った時刻つきで残る"""
    samples, recv, x, v = [], [], 3.4, 0.0
    dt, t, t_end = 0.01, 0.0, slow_after + slow_for
    k = 0
    while t <= t_end + 1e-9:
        if k % 20 == 0:
            samples.append([100.0 + t, x, 0.0])
            recv.append(500.0 + t + 0.05)
        target = v_fast if t < slow_after else v_slow
        v += max(-dt / 0.3, min(dt / 0.3, target - v)) if t >= 0.5 or t >= slow_after else 0.0
        if t < 0.5:
            v = v_fast * t / 0.5
        x -= v * dt
        t += dt
        k += 1
    log = [[500.0, "CLEAR", "", 3000, 0.0, 0.0], [500.02, "CLEAR", "", 3000, 0.0, 0.1],
           [500.0 + slow_after, "SLOW", "前方障害物で減速 1.80m", 1800, 1.0, 0.093]]
    output = [{"sentPm": 100, "thrOut": 0.1, "t": 500.6}]
    cfg = dict(CFG, safety=dict(P), guard_source="ラズパイの安全ガードが今使っている値")
    return {"kind": "straight", "throttle": 0.10, "steer": 0.0, "why": "安全ガードが SLOW になった（前方障害物で減速 1.80m）",
            "samples": samples, "recv": recv, "drive": [[0.1, 0.0], [0.093, 0.0]], "output": output,
            "guard": {"safety_log": log, "hit": True, "plan": []}, "cfg": cfg}


class TestThrottleSegments:
    """安全ガードが途中でスロットルを変えた回は、捨てずに、実際に出したスロットルごとの区間で速さを出す"""

    def test_split_by_actual_throttle(self, tmp_path):
        run = guard_slowed_run(2.0, 2.0)
        r = analyze(run)
        assert r.guard_hit and r.segments is not None and len(r.segments) == 2
        (t1, v1), (t2, v2) = r.points
        assert (t1, t2) == (0.1, 0.093)
        assert v1 == pytest.approx(1.0, abs=0.03) and v2 == pytest.approx(0.7, abs=0.05)
        assert "実際に出したスロットルごとに区切った" in r.message
        save_run(tmp_path, run)
        text = "\n".join(report_dir(tmp_path))
        assert "スロットル 0.093 → 本当の速さ 0.7" in text and "（実際に出したスロットルの区間）" in text

    def test_short_segment_is_shown(self, tmp_path):
        run = guard_slowed_run(2.0, 0.6)
        r = analyze(run)
        assert len(r.segments) == 2 and r.segments[1].speed is None
        assert r.points == [(0.1, pytest.approx(1.0, abs=0.03))]
        assert "スロットル 0.093 の区間" in r.message and "短すぎて速さを出せない区間" in r.message
        save_run(tmp_path, run)
        assert "短すぎて速さを出せない区間" in "\n".join(report_dir(tmp_path))

    def test_old_run_says_commanded_throttle(self, tmp_path):
        r = analyze(json.loads((FIX / "080909_straight_+0.10.json").read_text(encoding="utf-8")))
        assert r.segments is None and "スロットルの時刻が記録に無い" in r.message
        shutil.copy(FIX / "080909_straight_+0.10.json", tmp_path)
        assert "（スロットルは指令の値。安全ガードが途中で変えたので" in "\n".join(report_dir(tmp_path))


class TestSpeedEvidence:
    """走る前の速さの見積もり: 前の日の記録・測れなかった回の近づく速さも使う"""

    def test_earlier_day(self, tmp_path, capsys):
        shutil.copytree(FIX, tmp_path / "20261217")
        (tmp_path / "20261218").mkdir()             # 今日はまだ何も無い
        ev, day = speed_evidence(tmp_path)
        assert day == "2026-12-17" and max(v for _, v in ev) > 1.0
        v, src = expected_speed(0.08, 0.0933, ev, day)
        assert v > 1.0 and "2026-12-17" in src
        for kind in ("straight", "brake"):
            x, need, plan = run_plan(P, kind, 0.0933, v, CAM_X, MC)
            assert need > 3.5                       # 2.7m では近すぎる、と分かる
            # マーカーが使える 3.5m より遠いので走らせない。どの値をどう変えればよいかまで出す
            msg = start_problem(3.45, x, need, plan, src, 3.5, MC, 0.25)
            assert msg is not None and f"走り出しに要る距離 {need:.2f}m" in msg and "3.5m より遠いので走らせない" in msg
            assert "一辺 25cm で 3.5m → 一辺 50cm で約 7m" in msg
            assert "vision.yaml の marker_size:" in msg and "marker_check.max_distance:" in msg and "marker_check.marker_z:" in msg
            with capsys.disabled():
                print(f"\n[look の例 {kind}・2026-12-17 の記録から] 走れない（{msg}）")

    def test_spike_does_not_inflate(self, tmp_path):
        """1 回だけ、2 枚続けてマーカーを見まちがえた（40cm 近くに見えた）回があっても、見積もりは本当の速さの近く"""
        d = tmp_path / "20261218"
        for spike in (False, True):
            samples = [[100.0 + 0.2 * i, 4.0 - 1.0 * max(0.0, 0.2 * i - 0.25), 0.0] for i in range(14)]
            if spike:
                for i in (9, 10):
                    samples[i][1] -= 0.4
            run = {"kind": "straight", "throttle": 0.10, "steer": 0.0, "why": "マーカーまで 2.3m で止めた",
                   "samples": samples, "drive": [[0.093, 0.0]], "cfg": dict(CFG)}
            save_run(d, run)
            short = dict(run, samples=samples[:8], why="マーカーが見えなくなった")   # 測れなかった回（近づく速さで見る）
            assert not analyze(short).ok
            save_run(d, short)
        ev, _ = speed_evidence(tmp_path)
        v, _ = expected_speed(0.08, 0.0933, ev)
        assert v == pytest.approx(1.0, abs=0.12)

    def test_failed_run_counts(self, tmp_path):
        run = json.loads((FIX / "081144_straight_+0.09.json").read_text(encoding="utf-8"))
        run["samples"] = run["samples"][:6]          # 短くて速さは出せない回
        assert not analyze(run).ok
        save_run(tmp_path / "20261218", run)
        ev, _ = speed_evidence(tmp_path)
        assert ev and max(v for _, v in ev) > 0.5     # まだ加速中の短い回なので、本当の速さ（約 1 m/s）より低めに出る

    def test_nothing(self, tmp_path):
        assert speed_evidence(tmp_path) == ([], "")
        assert expected_speed(0.08, 0.0933, [])[1] == UNKNOWN_SPEED


def test_settled_with_jitter():
    """止まったあと、位置が ±1.5cm ぶれても「止まった」と見る（brake_still と同じ見分け）"""
    rng = np.random.default_rng(4)
    samples = brake_samples(noise=0.0)
    t_rest = 101.8 + 0.15 + 1.0 / 2.0 + 0.05
    jit = [PoseSample(s.t, s.x + (rng.uniform(-0.015, 0.015) if s.t > t_rest else 0.0), s.y) for s in samples]
    post = [s for s in jit if s.t > 101.8]
    tail = [s.x for s in post if s.t >= post[-1].t - 0.4]
    assert max(tail) - min(tail) >= 0.02             # 前のやり方（0.4 秒の最大 − 最小 < 0.02m）では「止まっていない」になっていた
    b = brake_fit(jit, 101.8, still_s=0.8, still_move=0.03)
    assert b.settled and b.settled == brake_still(post, 0.8, 0.03)
    assert b.distance == pytest.approx(0.40, abs=0.02)


class TestExpectedSpeedCases:
    """走る前の速さの見積もり: 記録のスロットルが同じ・もっと強い・もっと弱い（2026-12-18 から）"""

    @staticmethod
    def model(t: float) -> float:
        return max(0.0, 2.4 * (t - 0.06))

    def test_same_throttle(self):
        v, src = expected_speed(self.model(0.0933), 0.0933, [(0.093, 1.05), (0.093, 0.90), (0.13, 1.9)], "2026-12-17", self.model)
        assert v == 1.05 and "同じスロットル" in src

    def test_only_stronger(self):
        v, src = expected_speed(self.model(0.0933), 0.0933, [(0.13, 1.6), (0.16, 2.4)], model_at=self.model)
        assert v == 1.6 and "もっと強いスロットル" in src

    def test_only_weaker_is_extrapolated_upward(self):
        """0.093 で 1.05 m/s（換算 0.08 の約 13 倍）しか無いとき、0.13 は 13 倍 × 換算 0.17 ≈ 2.2 m/s と見る
        （弱いスロットルの 1.05 m/s のままだと、走り出しが近すぎる）"""
        v, src = expected_speed(self.model(0.13), 0.13, [(0.093, 1.05)], model_at=self.model)
        assert v == pytest.approx(1.05 / self.model(0.093) * self.model(0.13))
        assert v > 2.0 and "強いほうへ延ばした見積もり" in src
        x, need, plan = run_plan(P, "straight", 0.13, v, CAM_X, MC)
        assert need > run_plan(P, "straight", 0.13, 1.05, CAM_X, MC)[1]


def test_image_lag_grows_when_images_pile_up():
    """2026-12-18 の実機: 画像の時計は PC より 0.2 秒進み、届く遅れが走るうちに 2 秒まで伸びた"""
    from agv_vision.marker_guard import image_lag
    stamps = [100.0, 100.2, 100.4, 100.6]
    recv = [99.8, 100.0, 100.9, 101.6]          # 最初の 2 枚は待たずに届いた（時計のずれ −0.2）、あとはたまった
    samples = [PoseSample(t, 3.0, 0.0) for t in stamps]
    assert image_lag(samples, recv, 101.6) == pytest.approx(1.2)   # 撮ってから 1.0 秒 + 時計のずれ 0.2
    assert image_lag(samples[:2], recv[:2], 100.05) == pytest.approx(0.05)
    assert image_lag([], [], 5.0) == 0.0
