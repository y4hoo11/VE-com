"""LiDAR で車の動きを測る（スキャンの重ね合わせ = ICP）。ROS に依存しない。numpy だけで動く（ラズパイ向けに軽く）。

前の 1 周（スキャン）と今の 1 周を重ねて、その間に車がどれだけ動いたか（前後 dx・横 dy・向き dyaw）を出す。
- 点と「壁の線」の距離を小さくする方法（point-to-line ICP）。点と点よりも、壁ぞいに滑りにくい
- 点は車体の座標（base_link。x が前、y が左）。動きは「前のスキャンのときの車体の座標」で表す
- うまく重ならないとき（点が少ない・ずれが大きい・前後の動きが決まらない廊下など）は None を返す（使わない）
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass
class Motion:
    dx: float          # 前へ [m]
    dy: float          # 左へ [m]
    dyaw: float        # 反時計回り [rad]
    rmse: float        # 重ねたあとの、点と壁の線の距離のばらつき [m]
    inliers: float     # 使えた点の割合（0〜1）
    std_dx: float      # 前後の動きの確かさ（標準偏差の目安）[m]


def downsample(points: np.ndarray, cell: float) -> np.ndarray:
    """cell [m] の升目ごとに 1 点にする（点の数を減らして速くする）"""
    if len(points) == 0 or cell <= 0:
        return points
    key = np.floor(points / cell).astype(np.int64)
    _, idx = np.unique(key[:, 0] * 1_000_003 + key[:, 1], return_index=True)
    return points[np.sort(idx)]


def normals(points: np.ndarray, max_gap: float = 0.15) -> tuple[np.ndarray, np.ndarray]:
    """角度の順に並べた点の、となりの点から壁の向き（法線）を出す。戻り値 (法線 [N,2], 使えるか [N])"""
    n = len(points)
    nm = np.zeros((n, 2))
    ok = np.zeros(n, dtype=bool)
    if n < 3:
        return nm, ok
    prev = np.roll(points, 1, axis=0)
    nxt = np.roll(points, -1, axis=0)
    d = nxt - prev
    gap1 = np.linalg.norm(points - prev, axis=1)
    gap2 = np.linalg.norm(nxt - points, axis=1)
    ln = np.linalg.norm(d, axis=1)
    ok = (gap1 < max_gap) & (gap2 < max_gap) & (ln > 1e-4)
    nm[ok] = np.stack([-d[ok, 1], d[ok, 0]], axis=1) / ln[ok, None]
    return nm, ok


def _order_by_angle(points: np.ndarray) -> np.ndarray:
    return points[np.argsort(np.arctan2(points[:, 1], points[:, 0]))]


class ScanMatcher:
    def __init__(self, cfg: dict | None = None):
        c = cfg or {}
        self.cell = float(c.get("cell", 0.04))            # 点を間引く升目 [m]
        self.max_range = float(c.get("max_range", 6.0))   # これより遠い点は使わない（遠いほどぶれる）
        self.min_points = int(c.get("min_points", 40))
        self.iters = int(c.get("iters", 15))
        self.max_pair = float(c.get("max_pair", 0.25))    # これより離れた点どうしは組にしない [m]（だんだん小さく）
        self.min_inliers = float(c.get("min_inliers", 0.5))
        self.max_rmse = float(c.get("max_rmse", 0.04))
        self.max_std_dx = float(c.get("max_std_dx", 0.01))
        self.max_step = float(c.get("max_step", 0.3))     # 1 回でこれより大きく動いたことにはしない [m]
        self.max_points = int(c.get("max_points", 150))   # 今のスキャンから使う点の数の上限（ラズパイで軽くするため）

    def prepare(self, points: np.ndarray | None) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
        """1 周分の点を、重ね合わせ用に整える。(点, 法線, 法線が使えるか)"""
        if points is None or len(points) == 0:
            return None
        p = np.asarray(points, dtype=np.float64)
        r = np.hypot(p[:, 0], p[:, 1])
        p = p[np.isfinite(r) & (r < self.max_range)]
        p = _order_by_angle(downsample(p, self.cell))
        if len(p) < self.min_points:
            return None
        nm, ok = normals(p, max_gap=max(0.15, 3 * self.cell))
        if ok.sum() < self.min_points // 2:
            return None
        return p, nm, ok

    def match(self, prev, cur, guess: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> Motion | None:
        """prev / cur は prepare() の戻り値。guess は動きの見込み（オドメトリから）。重ならなければ None"""
        if prev is None or cur is None:
            return None
        q_all, qn_all, qok = prev
        q, qn = q_all[qok], qn_all[qok]
        p = cur[0]
        if len(p) > self.max_points:                                        # 均等に間引く（前のスキャンはそのまま）
            p = p[np.linspace(0, len(p) - 1, self.max_points).astype(int)]
        tx, ty, th = guess
        pair = self.max_pair
        H = None
        res = np.zeros(0)
        used = 0
        for it in range(self.iters):
            c, s = math.cos(th), math.sin(th)
            pt = np.stack([c * p[:, 0] - s * p[:, 1] + tx, s * p[:, 0] + c * p[:, 1] + ty], axis=1)
            d2 = ((pt[:, None, :] - q[None, :, :]) ** 2).sum(axis=2)       # [N_cur, N_prev]
            j = np.argmin(d2, axis=1)
            dist = np.sqrt(d2[np.arange(len(pt)), j])
            m = dist < pair
            used = int(m.sum())
            if used < self.min_points // 2:
                return None
            ptm, qm, nm = pt[m], q[j[m]], qn[j[m]]
            res = ((ptm - qm) * nm).sum(axis=1)                             # 点と壁の線の距離（符号つき）
            # 小さな回転 dθ・移動 (dx, dy) で残差 n·(pt + dθ·(-pt.y, pt.x) + (dx, dy) − q) を 0 に近づける
            rot = nm[:, 0] * (-ptm[:, 1]) + nm[:, 1] * ptm[:, 0]
            J = np.stack([nm[:, 0], nm[:, 1], rot], axis=1)
            w = 1.0 / (1.0 + (res / 0.02) ** 2)                             # 外れた点は軽く（ロバスト化）
            H = (J * w[:, None]).T @ J
            g = (J * w[:, None]).T @ (-res)
            try:
                dxv = np.linalg.solve(H + 1e-9 * np.eye(3), g)
            except np.linalg.LinAlgError:
                return None
            # 今の変換に、小さな変換を重ねる
            dtx, dty, dth = float(dxv[0]), float(dxv[1]), float(dxv[2])
            c2, s2 = math.cos(dth), math.sin(dth)
            tx, ty = c2 * tx - s2 * ty + dtx, s2 * tx + c2 * ty + dty
            th += dth
            pair = max(0.08, pair * 0.8)
            if abs(dtx) < 1e-4 and abs(dty) < 1e-4 and abs(dth) < 1e-4 and it >= 3:
                break
        if H is None or len(res) == 0:
            return None
        rmse = float(np.sqrt(np.mean(res ** 2)))
        inl = used / max(1, len(p))
        try:
            cov = np.linalg.inv(H) * max(rmse, 0.005) ** 2
            std_dx = float(math.sqrt(max(0.0, cov[0, 0])))
        except np.linalg.LinAlgError:
            return None
        if rmse > self.max_rmse or inl < self.min_inliers or std_dx > self.max_std_dx:
            return None
        if math.hypot(tx, ty) > self.max_step or abs(th) > 0.5:
            return None
        return Motion(tx, ty, th, rmse, inl, std_dx)
