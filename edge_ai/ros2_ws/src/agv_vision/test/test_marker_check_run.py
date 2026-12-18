"""marker_check の 1 回の走り（MarkerCheck.run・measure）を、作り物の車と安全ガードで動かすテスト（2026-12-18 から）。
ROS の通信もカメラも使わない（rclpy などの import だけ要る。ROS の開発用イメージで動かす）。本当の時間で 1 回 3〜5 秒かかる。

作り物の車: 指令の速さが 0 より大きければ 0.5 秒で 1 m/s まで加速（2026-12-17 の実機と同じくらい。換算では 0.08 m/s）。
止める指令のあと 0.12 秒そのまま走り、2 m/s² で止まる。カメラは 5 枚/秒。
作り物の安全ガード: LiDAR で測った前端から壁まで・近づく速さで、guard_distances と同じ式で SLOW / HOLD にする。

    cd edge_ai/ros2_ws/src/agv_vision
    python3 -m pytest test/test_marker_check_run.py -q
"""
from __future__ import annotations

import copy
import json
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agv_main"))

mc_mod = pytest.importorskip("agv_vision.marker_check")

from agv_main.drive_model import SpeedModel  # noqa: E402
from agv_main.safety import guard_distances  # noqa: E402
from agv_vision.marker_fit import PoseSample  # noqa: E402
from agv_vision.marker_guard import guard_params  # noqa: E402


class FakeCar(threading.Thread):
    def __init__(self, check, x0: float, delay: float = 0.12, decel: float = 2.0, guard_on: bool = True,
                 thr_in: float | None = None):
        super().__init__(daemon=True)
        self.check, self.x, self.v, self.cmd = check, x0, 0.0, 0.0
        self.delay, self.decel, self.guard_on = delay, decel, guard_on
        self.stop_at: float | None = None
        self.thr_in = thr_in       # 指定すると、agv/safety の "thrIn"（安全ガードが見るスロットル）として知らせる
        self.alive = True

    def run(self):
        dt, t_cam, t0 = 0.01, 0.0, time.time()
        p = guard_params(self.check.cfg["safety"], 0.45)
        while self.alive:
            now = time.time() - t0
            if self.cmd > 0:
                self.stop_at = None
                self.v = min(1.0, self.v + 2.0 * dt)
            else:
                if self.stop_at is None:
                    self.stop_at = now
                if now - self.stop_at > self.delay:
                    self.v = max(0.0, self.v - self.decel * dt)
            self.x -= self.v * dt
            if self.thr_in is not None and self.cmd > 0:
                msg = type("Msg", (), {"data": json.dumps({"state": "CLEAR", "reason": "", "throttle": 0.093,
                                                           "thrIn": self.thr_in})})()
                self.check._on_safety(msg)
            if self.guard_on and self.cmd > 0:
                gap = self.x + 0.215 - 0.225
                stop_d, slow_d, _ = guard_distances(p, 0.093, 0.0, self.v)
                state = "HOLD" if gap <= stop_d else "SLOW" if gap < slow_d else "CLEAR"
                with self.check.lock:
                    if state != self.check.safety and self.check.rec_safety is not None:
                        self.check.rec_safety.append([time.time(), state, f"前方障害物 {gap:.2f}m", int(gap * 1000), self.v])
                self.check.safety = state
            if now >= t_cam:
                t_cam += 0.2
                s = PoseSample(time.time() - 3.0, self.x, 0.0)   # カメラの時計は 3 秒ずれている
                with self.check.lock:
                    self.check.seen_at = time.time()
                    self.check.front = s
                    if self.check.rec_front is not None:
                        self.check.rec_front.append(s)
                        self.check.rec_recv.append(self.check.seen_at)
                    if self.check.rec_drive is not None and self.cmd > 0:
                        self.check.rec_drive.append((0.093, 0.0))
            time.sleep(dt)


class FakeCheck(mc_mod.MarkerCheck):
    def __init__(self, out_dir: Path):      # ROS のノードは作らない
        self.cfg = copy.deepcopy(mc_mod.DEFAULTS)
        self.cfg["marker_check"]["out_dir"] = str(out_dir)
        self.cfg["marker_check"]["max_s"] = 4.0
        self.lock = threading.Lock()
        self.seen_at, self.front = 0.0, None
        self.rec_front = self.rec_drive = self.rec_out = self.rec_recv = self.rec_safety = None
        self.mid, self.offsets = 0, {0: 0.0, 1: -1.0, 2: 1.0}   # 壁に向かって左から 2・0・1 番
        self.seen_by_id, self.front_by_id = {}, {}
        self.rec_obs = self.rec_frames = self.rec_frames_recv = None
        self.last_out = []
        self.guard_live = None
        self.speed_model = SpeedModel(self.cfg["speed_model"])
        self.safety, self.safety_reason = "CLEAR", ""
        self.info = {"esp32": True, "autocal": {"applied": False}}
        self.frames, self.last_stamp = 0, 0.0
        self.loc = type("Loc", (), {"camera_xy": (0.215, -0.02)})()
        self.car: FakeCar | None = None

    def count_subscribers(self, topic: str) -> int:
        return 1

    def count_publishers(self, topic: str) -> int:
        return 1

    def send(self, v: float, w: float) -> None:
        if self.car is not None:
            self.car.cmd = v

    def out_dir(self) -> Path:
        return Path(self.cfg["marker_check"]["out_dir"])


def drive(tmp_path, kind: str, x0: float = 3.8):
    check = FakeCheck(tmp_path)
    check.car = FakeCar(check, x0)
    check.car.start()
    time.sleep(0.3)
    try:
        return check.measure(kind, 0.10, 0.0)
    finally:
        check.car.alive = False


def test_straight_stops_before_the_guard(tmp_path):
    res, path = drive(tmp_path, "straight")
    assert "安全ガードが減速を始める手前" in res.message, res.message
    assert not res.guard_hit
    assert res.ok and res.speed == pytest.approx(1.0, abs=0.08)
    assert path.exists()


def test_brake_run(tmp_path, capsys):
    res, path = drive(tmp_path, "brake")
    assert res.brake is not None, res.message
    b = res.brake
    assert b.speed == pytest.approx(1.0, abs=0.1)
    assert b.settled
    # 止める指令が届くまでの遅れ（指令ループ 0.05 秒）+ 車の遅れ 0.12 秒。画像の時計のずれは直してある
    assert 0.05 <= b.delay <= 0.45
    assert b.distance == pytest.approx(b.speed * b.delay + b.speed ** 2 / (2 * b.decel), abs=0.06)
    with capsys.disabled():
        print("\n[作り物の車でブレーキの回] " + res.message)


def test_guard_hit_is_kept(tmp_path):
    """止める所の余裕を 0 にして、ガードが先に減速させるようにする → その回は残り、理由が出る"""
    check = FakeCheck(tmp_path)
    check.cfg["marker_check"].update({"guard_margin": -0.6, "guard_lookahead_s": 0.0})
    check.car = FakeCar(check, 3.8)
    check.car.start()
    time.sleep(0.3)
    try:
        res, path = check.measure("straight", 0.10, 0.0)
    finally:
        check.car.alive = False
    assert res.guard_hit and "安全ガードが SLOW になった" in res.message
    assert "安全ガード: 最後の画像で" in res.message and "ラズパイの言い分: SLOW" in res.message
    assert path.exists()


def test_guard_input_throttle_is_used(tmp_path):
    """ラズパイの安全ガードが見るスロットル（thrIn。自動補正・ラズパイの換算の後）が自分の見積もりより強ければ、
    そのスロットルで止める所を出す"""
    check = FakeCheck(tmp_path)
    check.car = FakeCar(check, 3.8, thr_in=0.3)
    check.car.start()
    time.sleep(0.3)
    try:
        res, path = check.measure("straight", 0.10, 0.0)
    finally:
        check.car.alive = False
    run = json.loads(path.read_text(encoding="utf-8"))
    plan = run["guard"]["plan"]
    assert plan and all(e[3] == 0.3 for e in plan[1:])
    assert any(len(e) > 6 and e[6] == 0.3 for e in run["guard"]["safety_log"])


def test_autocal_applied_refuses(tmp_path):
    """走りながらの自動補正が使われていたら、まっすぐ・ブレーキは走らせない（直し方も出す）"""
    check = FakeCheck(tmp_path)
    check.safety = "CLEAR"
    with check.lock:
        check.seen_at, check.front = time.time() + 100.0, PoseSample(0.0, 3.4, 0.0)   # マーカーが見えている
    check.info = {"esp32": True, "autocal": {"applied": True}}
    for kind in ("straight", "brake"):
        p = check.problems(kind, 0.0, 0.10)
        assert any("自動補正が使われている" in s and "start_robot.sh measure" in s for s in p)
    assert not any("自動補正" in s for s in check.problems("turn", 1.0, 0.10))
    check.info = {"esp32": True, "autocal": {"applied": False}}
    assert not any("自動補正" in s for s in check.problems("straight", 0.0, 0.10))


def seen(check: FakeCheck, **marks):
    """今見えているマーカー（番号 → (前, 左)）を入れる"""
    now = time.time()
    for k, (x, y) in marks.items():
        i = int(k[1:])
        check.seen_by_id[i] = now
        check.front_by_id[i] = PoseSample(now, x, y, i)


def test_turn_placement_with_three_markers(tmp_path):
    """曲がる回は、曲がる側の端のマーカーが画面の真ん中より曲がる側にあるか、まだ画面の外なら走れる"""
    check = FakeCheck(tmp_path)
    seen(check, m1=(2.5, 0.0))                       # 1 番（右の端）に向けた。0・2 番は左の画面の外
    assert check.turn_side_problem(1.0) is None      # 左に曲がる: 0・1 番がこれから入ってくる
    assert "右の端の 1 番" in check.turn_side_problem(-1.0)   # 右に曲がる: 右にはもうマーカーが無い
    check2 = FakeCheck(tmp_path)
    seen(check2, m2=(2.5, 0.5), m0=(2.5, -0.5))      # 2 番（左の端）が左に見えている
    assert check2.turn_side_problem(1.0) is None
    assert check2.problems("turn", 1.0) == []
    check3 = FakeCheck(tmp_path)
    seen(check3, m0=(1.2, 0.3))
    assert any("1.8m 以上離す" in p for p in check3.problems("turn", -1.0))
