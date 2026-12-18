"""マーカーで測った位置から速さと曲がり方を出す計算（marker_fit.py。marker_check が使う）のテスト。ROS もカメラもいらない。

    cd edge_ai/ros2_ws/src/agv_vision
    python3 -m pytest test/test_marker_fit.py -q
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_vision.marker_fit import PoseSample, is_stalled, recommend, stall_samples, straight_speed, turn_result  # noqa: E402

L = 0.257


def drive(v: float, steer_deg: float, seconds: float, hz: float = 10.0, noise: float = 0.0, accel_s: float = 0.0,
          x0: float = 2.5, y0: float = 0.3, th0: float = math.pi, seed: int = 1) -> list[PoseSample]:
    """シミュレーターと同じ自転車モデル（車体の中心で ω = v·tan(舵角)/L）で走った位置。加速は accel_s 秒で直線的に"""
    rng = np.random.default_rng(seed)
    x, y, th = x0, y0, th0
    out = []
    dt = 1.0 / hz
    for i in range(int(seconds * hz) + 1):
        t = i * dt
        out.append(PoseSample(100.0 + t, x + rng.normal(0, noise), y + rng.normal(0, noise)))
        vi = v * min(1.0, t / accel_s) if accel_s > 0 else v
        th += vi * math.tan(math.radians(steer_deg)) / L * dt
        x += vi * math.cos(th) * dt
        y += vi * math.sin(th) * dt
    return out


class TestStraight:
    def test_speed(self):
        assert straight_speed(drive(0.45, 0.0, 3.0, accel_s=0.5), skip_s=0.7) == pytest.approx(0.45, rel=0.02)

    def test_speed_with_noise(self):
        assert straight_speed(drive(0.30, 0.0, 4.0, noise=0.01), skip_s=0.7) == pytest.approx(0.30, rel=0.05)

    def test_too_short(self):
        assert straight_speed(drive(0.3, 0.0, 1.0), skip_s=0.7) is None

    def test_not_moving(self):
        assert straight_speed(drive(0.0, 0.0, 3.0), skip_s=0.7) is None


CAM = (0.215, -0.02)   # robot.yaml の camera_mount


def seen_from_camera(v: float, steer_deg: float, seconds: float, start_bearing_deg: float, dist: float = 2.2,
                     hz: float = 10.0, accel_s: float = 0.3, noise: bool = True, seed: int = 2) -> list[PoseSample]:
    """マーカー（原点）に向かう車が、ハンドルを切って走ったときに、カメラから見えるマーカーの位置。
    画角（左右 ±18°）の外に出た画像は入れない。noise: 方向 0.1°・距離 1% のぶれ"""
    rng = np.random.default_rng(seed)
    th = math.pi - math.copysign(math.radians(start_bearing_deg), steer_deg)
    x, y = dist, 0.0
    out, dt = [], 1.0 / hz
    for i in range(int(seconds * hz) + 1):
        t = i * dt
        c, s_ = math.cos(th), math.sin(th)
        fx = c * (-x) + s_ * (-y) - CAM[0]
        fy = -s_ * (-x) + c * (-y) - CAM[1]
        r, b = math.hypot(fx, fy), math.atan2(fy, fx)
        if abs(b) < math.radians(18) and fx > 0:
            if noise:
                r *= 1 + rng.normal(0, 0.01)
                b += rng.normal(0, math.radians(0.1))
            out.append(PoseSample(100.0 + t, r * math.cos(b), r * math.sin(b)))
        for k in range(50):                 # 細かく刻んで、ちゃんと円の上を走らせる
            tk = t + k * dt / 50
            vi = v * min(1.0, tk / accel_s) if accel_s > 0 else v
            x += vi * math.cos(th + 0.5 * vi * math.tan(math.radians(steer_deg)) / L * dt / 50) * dt / 50
            y += vi * math.sin(th + 0.5 * vi * math.tan(math.radians(steer_deg)) / L * dt / 50) * dt / 50
            th += vi * math.tan(math.radians(steer_deg)) / L * dt / 50
    return out


def kappa_now(steer: float, max_steer_deg: float = 25.0) -> float:
    """今の robot.yaml（max_steer_deg 25°）で思っている曲率（当てはめの初めの値）"""
    return math.tan(steer * math.radians(max_steer_deg)) / L


class TestTurn:
    @pytest.mark.parametrize("steer, real_deg", [(1.0, 20.0), (-1.0, 20.0), (0.6, 12.0), (1.0, 28.0)])
    def test_recovers_steer_angle(self, steer, real_deg):
        """実機の本当の舵角を、マーカーまでの距離と方向の並びから出す（今の換算 25° からずれていても）"""
        rec = seen_from_camera(0.35, math.copysign(real_deg, steer), 4.0, start_bearing_deg=12.0)
        r = turn_result(rec, L, steer, cam=CAM, kappa0=kappa_now(steer), skip_s=0.5)
        assert r is not None and r.direction_ok
        assert r.steer_deg == pytest.approx(real_deg, abs=1.0)
        assert r.max_steer_deg == pytest.approx(real_deg / abs(steer), abs=1.7)
        assert abs(r.yaw_rate) == pytest.approx(0.35 * math.tan(math.radians(real_deg)) / L, rel=0.08)
        assert r.speed == pytest.approx(0.35, rel=0.08)
        assert r.bearing_err_deg < 0.3

    def test_exact_without_noise(self):
        rec = seen_from_camera(0.5, 22.0, 4.0, start_bearing_deg=12.0, noise=False)
        r = turn_result(rec, L, 1.0, cam=CAM, kappa0=kappa_now(1.0), skip_s=0.5)
        assert r.steer_deg == pytest.approx(22.0, abs=0.05)
        assert r.speed == pytest.approx(0.5, rel=0.01)

    def test_wrong_direction(self):
        """左に切ったのに右へ曲がった（ハンドルの向きが逆）"""
        rec = seen_from_camera(0.35, -20.0, 4.0, start_bearing_deg=12.0)
        r = turn_result(rec, L, 1.0, cam=CAM, kappa0=kappa_now(1.0))
        assert r is not None and not r.direction_ok

    def test_too_little_turn(self):
        rec = seen_from_camera(0.35, 20.0, 0.3, start_bearing_deg=12.0, accel_s=0.0)
        assert turn_result(rec, L, 1.0, cam=CAM, kappa0=kappa_now(1.0)) is None


class TestStall:
    def test_not_moving_stops(self):
        """スロットルを出しているのに 1 秒動かない → モーターが回っていないので止める"""
        assert is_stalled(drive(0.0, 0.0, 1.2, noise=0.003), stall_s=1.0, min_move=0.03)

    def test_not_moving_stops_even_with_jitter(self):
        """1 枚ごとの位置がぶれても、止まっていると分かる。止まっていれば映像は流れないので、角のぶれは 0.1 画素ほど
        （マーカーまで 3m で数 mm）の見込み。ここでは多めに 1cm ぶれるとする"""
        for seed in range(20):
            assert is_stalled(drive(0.0, 0.0, 1.2, noise=0.01, seed=seed), stall_s=1.0, min_move=0.03)

    def test_moving_is_fine(self):
        assert not is_stalled(drive(0.1, 0.0, 1.2), stall_s=1.0, min_move=0.03)

    def test_slow_moving_with_jitter_is_fine(self):
        """いちばん遅い 0.1 m/s で動いていれば、ぶれがあっても止めない"""
        for seed in range(20):
            assert not is_stalled(drive(0.1, 0.0, 1.2, noise=0.01, seed=seed), stall_s=1.0, min_move=0.03)

    def test_wait_until_enough_time(self):
        assert not is_stalled(drive(0.0, 0.0, 0.5), stall_s=1.0, min_move=0.03)


class TestRecommend:
    def test_values(self):
        """実機が速かった（gain 2.4 → 4.0）ときの、robot.yaml・nav2_params.yaml に書く値"""
        rec = recommend(4.0, 0.06, 20.0, min_throttle=0.087, wheelbase=L, old_gain=2.4, old_deadband=0.06)
        assert rec.floor_speed == pytest.approx(4.0 * 0.027)                 # 0.108 m/s
        assert rec.min_speed == pytest.approx(0.11)
        assert rec.cruise_speed == pytest.approx(4.0 * 0.40 / 2.4)          # 今の巡航と同じ強さ → 0.667 m/s
        assert rec.nav2_min_approach == pytest.approx(0.12)                  # 今のほうが速いので今のまま
        assert rec.nav2_scaling_min == pytest.approx(0.15)
        assert rec.turning_radius == pytest.approx(math.ceil((L / math.tan(math.radians(20.0)) + 0.05) * 100) / 100)

    def test_nav2_lowest_speed_not_below_floor(self):
        """いちばん弱いスロットルで出る速さより、Nav2 のいちばん遅い速さを遅くしない"""
        rec = recommend(8.0, 0.06, None, min_throttle=0.087, wheelbase=L, old_gain=2.4, old_deadband=0.06)
        assert rec.floor_speed == pytest.approx(0.216)
        assert rec.nav2_min_approach == pytest.approx(0.22)
        assert rec.nav2_scaling_min == pytest.approx(0.22)
        assert rec.turning_radius is None

    def test_floor_inside_deadband(self):
        """測った deadband がいちばん弱いスロットル以上 → その強さでは動かないと分かる。0 以下の速さは勧めない"""
        rec = recommend(4.0, 0.09, None, min_throttle=0.087, wheelbase=L, old_gain=2.4, old_deadband=0.06)
        assert not rec.floor_moves
        assert rec.min_speed >= 0.0


WALL = {0: 0.0, 1: -1.0, 2: 1.0}   # 壁に向かって左から 2・0・1 番（実機と同じ）。中心どうし 1 m（左が +）


def seen_on_wall(v: float, steer_deg: float, seconds: float, aim_y: float, dist: float = 2.5, wall_deg: float = 0.0,
                 hz: float = 5.0, accel_s: float = 0.3, fov_deg: float = 22.5, seed: int = 3) -> list[PoseSample]:
    """壁に並べたマーカー（WALL）に向かう車が、ハンドルを切って走ったときに、カメラから見える位置（画像 1 枚に何枚でも）。
    車は (dist, 0) から、壁の上の y = aim_y の所に向かって走り出す。壁は wall_deg だけ回っている（左回りが +）。
    方向 0.1°・距離 1% のぶれ"""
    rng = np.random.default_rng(seed)
    wa = math.radians(wall_deg)
    marks = {i: (off * math.sin(wa), -off * math.cos(wa)) for i, off in WALL.items()}   # 車は -x 向きなので、車の左は -y
    x, y = dist, 0.0
    th = math.atan2(aim_y - y, -x)
    out, dt = [], 1.0 / hz
    k = math.tan(math.radians(steer_deg)) / L
    for i in range(int(seconds * hz) + 1):
        t = i * dt
        c, s_ = math.cos(th), math.sin(th)
        for mid, (mx, my) in marks.items():
            fx = c * (mx - x) + s_ * (my - y) - CAM[0]
            fy = -s_ * (mx - x) + c * (my - y) - CAM[1]
            r, b = math.hypot(fx, fy), math.atan2(fy, fx)
            if abs(b) < math.radians(fov_deg) and fx > 0:
                r *= 1 + rng.normal(0, 0.01)
                b += rng.normal(0, math.radians(0.1))
                out.append(PoseSample(100.0 + t, r * math.cos(b), r * math.sin(b), mid))
        for j in range(50):
            tk = t + j * dt / 50
            vi = v * min(1.0, tk / accel_s) if accel_s > 0 else v
            th += vi * k * dt / 50
            x += vi * math.cos(th) * dt / 50
            y += vi * math.sin(th) * dt / 50
    return out


class TestTurnWithWallMarkers:
    def test_three_markers_measure_a_longer_turn(self):
        """左に曲がる回: 右の端の 1 番に向けて走り出すと、0 番・2 番が順に画面に入り、1 枚だけより長く向きの変化を測れる"""
        rec = seen_on_wall(0.9, 12.0, 3.0, aim_y=1.0)
        assert {p.id for p in rec} == {0, 1, 2}
        r = turn_result(rec, L, 0.5, cam=CAM, kappa0=kappa_now(0.5), skip_s=0.5, offsets=WALL)
        assert r is not None and r.direction_ok
        assert r.steer_deg == pytest.approx(12.0, abs=1.0)
        assert r.speed == pytest.approx(0.9, rel=0.08)
        assert r.marker_ids == (0, 1, 2)
        only0 = [p for p in rec if p.id == 0]
        r0 = turn_result(only0, L, 0.5, cam=CAM, kappa0=kappa_now(0.5), skip_s=0.5)
        assert abs(r.sweep_deg) > 50.0
        assert r0 is None            # 0 番だけでは、写っている画像が 6 枚に足りず測れない

    def test_wall_not_square_to_the_car(self):
        """壁が車の最初の向きに対して 8° 回っていても、壁の向きも当てはめるので舵角は合う"""
        rec = seen_on_wall(0.9, 12.0, 3.0, aim_y=1.0, wall_deg=8.0)
        r = turn_result(rec, L, 0.5, cam=CAM, kappa0=kappa_now(0.5), skip_s=0.5, offsets=WALL)
        assert r is not None
        assert r.steer_deg == pytest.approx(12.0, abs=1.0)

    def test_right_turn(self):
        rec = seen_on_wall(0.9, -12.0, 3.0, aim_y=-1.0)
        r = turn_result(rec, L, -0.5, cam=CAM, kappa0=kappa_now(-0.5), skip_s=0.5, offsets=WALL)
        assert r is not None and r.direction_ok
        assert r.steer_deg == pytest.approx(12.0, abs=1.0)


def test_stall_samples_use_one_marker():
    """動いたかどうかは、1 枚のマーカーの位置で見る（違うマーカーを混ぜると、止まっていても動いたように見える）"""
    obs = []
    for i in range(10):
        t = 100.0 + 0.2 * i
        obs += [PoseSample(t, 2.5, 0.0, 0), PoseSample(t, 2.5, 1.0, 1)]
    picked = stall_samples(obs)
    assert len(picked) == 10 and {p.y for p in picked} == {0.0}
    assert is_stalled(picked, 1.0, 0.03)
    assert stall_samples([]) == []
