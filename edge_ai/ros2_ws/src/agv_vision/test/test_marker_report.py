"""marker_check で測った回を残す・読み直す・まとめる（marker_report.py）のテスト。ROS もカメラもいらない。

    cd edge_ai/ros2_ws/src/agv_vision
    python3 -m pytest test/test_marker_report.py -q
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agv_main"))   # speed_fit を使う

from agv_vision.marker_report import STALL, actual, analyze, load_runs, main, output_text, report_dir, save_run  # noqa: E402
from test_marker_fit import CAM, L, drive, seen_from_camera  # noqa: E402

CFG = {"speed_model": {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": 0.087},
       "vehicle": {"wheelbase": L, "max_steer_deg": 25.0, "max_steer_rate": 1.5},
       "camera_xy": list(CAM), "accel_s": 0.7,
       "nav2_desired_linear_vel": 0.40, "nav2_min_approach_linear_velocity": 0.12,
       "nav2_regulated_linear_scaling_min_speed": 0.15}


def straight_run(thr: float, v: float, why: str = "マーカーまで 1.70m で止めた") -> dict:
    samples = [[s.t, s.x, s.y] for s in drive(v, 0.0, 3.0, accel_s=0.5)]
    return {"kind": "straight", "throttle": thr, "steer": 0.0, "why": why, "vbat": 7.9,
            "samples": samples, "drive": [[thr, 0.0]] * 3, "cfg": CFG}


def turn_run(steer: float, real_deg: float) -> dict:
    samples = [[s.t, s.x, s.y] for s in seen_from_camera(0.35, math.copysign(real_deg, steer), 4.0, start_bearing_deg=12.0)]
    return {"kind": "turn", "throttle": 0.10, "steer": steer, "why": "マーカーが見えなくなった", "vbat": 7.8,
            "samples": samples, "drive": [[0.10, steer]] * 3, "cfg": CFG}


class TestFiles:
    def test_save_and_load_in_order(self, tmp_path):
        a = save_run(tmp_path, straight_run(0.10, 0.10))
        b = save_run(tmp_path, straight_run(0.10, 0.10))      # 同じ秒に 2 回でも上書きしない
        assert a != b
        runs = load_runs(tmp_path)
        assert [r["_file"] for r in runs] == sorted([a.name, b.name])
        assert runs[0]["samples"] == straight_run(0.10, 0.10)["samples"]

    def test_broken_file_is_skipped(self, tmp_path):
        (tmp_path / "000000_bad.json").write_text("{", encoding="utf-8")
        save_run(tmp_path, straight_run(0.10, 0.10))
        assert len(load_runs(tmp_path)) == 1


class TestActual:
    def test_uses_what_the_robot_sent(self):
        assert actual([[0.0, 0.0], [0.11, 0.9], [0.11, 0.9]], 0.10, 1.0) == (0.11, 0.9, "")

    def test_throttle_changed_while_running(self):
        assert "途中でスロットルが変わった" in actual([[0.10, 0.0], [0.12, 0.0]], 0.10, 0.0)[2]

    def test_nothing_from_the_robot(self):
        thr, steer, note = actual([], 0.10, 1.0)
        assert (thr, steer) == (0.10, 1.0) and "指令の値" in note


class TestAnalyze:
    def test_straight(self):
        r = analyze(straight_run(0.13, 0.45))
        assert r.ok and r.speed == pytest.approx(0.45, rel=0.02)
        assert "本当の速さ" in r.message

    def test_stalled(self):
        r = analyze(straight_run(0.10, 0.0, why=STALL))
        assert r.stalled and not r.ok

    def test_turn(self):
        r = analyze(turn_run(-1.0, 20.0))
        assert r.ok and r.turn.steer_deg == pytest.approx(20.0, abs=1.0)


class TestReport:
    def test_recommends_from_saved_runs(self, tmp_path):
        """実機が gain 4.0・deadband 0.06・舵角 20° だったとき"""
        for thr in (0.10, 0.13, 0.16):
            save_run(tmp_path, straight_run(thr, 4.0 * (thr - 0.06)))
        save_run(tmp_path, turn_run(1.0, 20.0))
        save_run(tmp_path, turn_run(-1.0, 20.0))
        text = "\n".join(report_dir(tmp_path))
        gain = float(text.split("speed_model.gain_mps: ")[1].split()[0])
        db = float(text.split("speed_model.deadband: ")[1].split()[0])
        steer = float(text.split("vehicle.max_steer_deg: ")[1].split()[0])
        assert gain == pytest.approx(4.0, rel=0.03)
        assert db == pytest.approx(0.06, abs=0.005)
        assert steer == pytest.approx(20.0, abs=1.0)
        assert "電池 7.80〜7.90 V" in text

    def test_stall_is_reported(self, tmp_path):
        save_run(tmp_path, straight_run(0.10, 0.0, why=STALL))
        text = "\n".join(report_dir(tmp_path))
        assert "動かなかった" in text and "おすすめの値は出せない" in text

    def test_empty(self, tmp_path):
        assert "測った回がない" in report_dir(tmp_path)[0]

    def test_cli(self, tmp_path, capsys):
        save_run(tmp_path, straight_run(0.13, 0.45))
        assert main([str(tmp_path)]) == 0
        assert "speed_model.gain_mps" in capsys.readouterr().out
        assert main([]) == 1


ESC93 = {"pm": 93, "us": 1418, "dir": "前進", "param": "esc_rev_us", "clipped": False}


class TestOutput:
    """ラズパイが ESP32 へ送った ‰ とパルス幅（robot_info の "drive"）の記録（2026-12-18 から）"""

    def test_shown_in_message(self):
        run = straight_run(0.13, 0.45)
        run["output"] = [{"sentPm": 0}, {"sentPm": 93, "esc": ESC93}, {"sentPm": 93, "esc": ESC93}]
        r = analyze(run)
        assert "出力: ESP32 へ +93‰ → 約 1418 µs（車の前進・esc_rev_us）" in r.message

    def test_changed_and_unknown_pulse(self):
        s = output_text([{"sentPm": 90}, {"sentPm": 93}, {"sentPm": 95}])
        assert "+93‰（途中で +90〜+95‰ に変わった）" in s
        assert "パルス幅は分からない" in s

    def test_old_runs_have_none(self):
        assert output_text(None) == ""
        assert "出力:" not in analyze(straight_run(0.13, 0.45)).message
