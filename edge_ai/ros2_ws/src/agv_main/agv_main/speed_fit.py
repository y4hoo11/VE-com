"""速さの換算（robot.yaml の speed_model の gain_mps・deadband）を実測で決めるための計算。ROS に依存しない。

speed_check（道具）が使う:
  壁に向かってまっすぐ走らせ、LiDAR で測った「正面の壁までの距離」が 1 秒あたりどれだけ縮むかから、
  本当の速さを出す。いくつかのスロットルで測って、  速さ = gain_mps × (スロットル − deadband)  の直線を当てはめる。
"""
from __future__ import annotations

import math

import numpy as np


def front_distance(ranges, angle_min: float, angle_increment: float, yaw_deg: float = 0.0,
                   half_deg: float = 5.0, range_min: float = 0.05) -> float | None:
    """車体の真正面（±half_deg）にある物までの距離 [m]（LiDAR から）。近い 3 点の中央値。見えなければ None。
    yaw_deg は robot.yaml の laser.yaw_deg（LiDAR の取り付けの向き）"""
    r = np.asarray(ranges, dtype=np.float64)
    if r.size == 0:
        return None
    a = angle_min + angle_increment * np.arange(r.size) + math.radians(yaw_deg)
    a = (a + math.pi) % (2 * math.pi) - math.pi
    ok = np.isfinite(r) & (r > range_min) & (np.abs(a) <= math.radians(half_deg))
    if not ok.any():
        return None
    near = np.sort(r[ok])[:3]
    return float(np.median(near))


def closing_speed(samples: list[tuple[float, float]], skip_s: float = 1.0, min_span_s: float = 0.8) -> float | None:
    """(時刻 [s], 正面の距離 [m]) の並びから、距離が縮む速さ [m/s]（最小二乗の直線の傾き）。
    走り出しの skip_s 秒（加速中）は使わない。使える時間が min_span_s 秒より短ければ None"""
    if len(samples) < 3:
        return None
    t0 = samples[0][0] + skip_s
    use = [(t, d) for t, d in samples if t >= t0]
    if len(use) < 3 or use[-1][0] - use[0][0] < min_span_s:
        return None
    t = np.array([u[0] for u in use])
    d = np.array([u[1] for u in use])
    slope = np.polyfit(t - t[0], d, 1)[0]
    return float(-slope)


def fit_speed_model(points: list[tuple[float, float]], deadband_now: float) -> tuple[float, float] | None:
    """(スロットル, 本当の速さ [m/s]) の組から (gain_mps, deadband) を出す。
    2 組以上: 直線を当てはめる。1 組だけ: deadband は今のままにして gain_mps だけ出す。出せなければ None"""
    pts = [(float(t), float(v)) for t, v in points if t > 0 and v > 0]
    if not pts:
        return None
    if len(pts) == 1 or len({round(t, 4) for t, _ in pts}) == 1:
        thr = sum(t for t, _ in pts) / len(pts)
        v = sum(v for _, v in pts) / len(pts)
        if thr <= deadband_now:
            return None
        return v / (thr - deadband_now), deadband_now
    t = np.array([p[0] for p in pts])
    v = np.array([p[1] for p in pts])
    gain, icpt = np.polyfit(t, v, 1)
    if gain <= 0:
        return None
    db = -icpt / gain
    if not (0.0 <= db < float(t.min())):   # 遊びがマイナス・測ったスロットルより大きい → 当てはまりが悪いので遊びは今のまま
        db = deadband_now
        gain = float(np.mean(v / np.maximum(t - db, 1e-3)))
    return float(gain), float(db)
