"""走りながら、速さの換算とハンドルの効きを自動で合わせる（ROS に依存しない）。2026-12-11 から。

LiDAR の重ね合わせ（laser_odom.py）で測った「本当の動き」と、スロットルから計算した「換算の動き」を比べる。

- 速さ: まっすぐ走っている間の「本当に進んだ距離 ÷ 換算で進んだ距離」を、前進・後退で別々に学習する（speed_scale）。
        オドメトリの速さにかけ、指令の速さ → スロットルの換算でも割る（Nav2 が言った速さで本当に走るように）
- ハンドル: 曲がっている間の「向きが変わった量 ÷ 進んだ距離」から実際の舵角を出し、
        「いっぱいに切ったときの舵角」（max_steer_deg）を学習する
- ジャイロ: ジャイロの回る向きが LiDAR と逆なら知らせる（robot.yaml ではなく ESP32 の imu_yaw_sign が逆）

学習した値は少しずつ（alpha）しか変えず、決まった範囲から出さない。学習が足りない間は今の換算のまま。
"""
from __future__ import annotations

import math
import threading
from dataclasses import dataclass

import numpy as np

from .laser_odom import Motion, ScanMatcher


@dataclass
class Snapshot:
    """LiDAR の 1 周を受け取ったときの、オドメトリ側の様子"""
    t: float
    model_s: float          # 換算で進んだ距離の合計（前進が +）[m]
    imu_yaw: float | None   # ジャイロの向き [rad]（使えなければ None）
    steer: float            # 実際に出したハンドル（-1〜1）
    thr: float              # 実際に出したスロットル
    steady_since: float     # ハンドル・スロットルが変わっていない時刻（この時刻から一定）


DEFAULTS = {
    "enabled": True,
    "apply_speed": True,        # 学習した速さの補正を使う
    "apply_steer": True,        # 学習したハンドルの効きを使う
    "update_dist": 0.3,         # これだけ（換算で）進むごとに 1 回学習する [m]
    "alpha": 0.3,               # 1 回の学習でどれだけ寄せるか（0〜1）
    "min_updates": 2,           # これだけ学習するまでは使わない
    "scale_min": 0.3,
    "scale_max": 4.0,
    "straight_steer": 0.25,     # 速さはハンドルがこれより小さい（ほぼまっすぐ）ときだけ学ぶ
    "turn_steer": 0.3,          # ハンドルの効きは、これより大きく切っているときだけ学ぶ
    "steer_deg_min": 10.0,
    "steer_deg_max": 45.0,
    "steady_s": 0.3,            # ハンドル・スロットルが変わってからこの秒数は学ばない（加速中・切っている途中）
    "laser": {},                # ScanMatcher の設定（laser_odom.py）
}


class AutoCal:
    def __init__(self, cfg: dict | None, wheelbase: float, max_steer_deg: float, threaded: bool = True):
        c = dict(DEFAULTS)
        c.update(cfg or {})
        self.cfg = c
        self.enabled = bool(c["enabled"])
        self.L = float(wheelbase)
        self.base_steer_deg = float(max_steer_deg)
        self.matcher = ScanMatcher(dict(c.get("laser") or {}))
        self.lock = threading.Lock()
        self.scale = {1: 1.0, -1: 1.0}
        self.n_speed = {1: 0, -1: 0}
        self._acc = {1: [0.0, 0.0], -1: [0.0, 0.0]}     # [本当の距離, 換算の距離]
        self.steer_deg: float | None = None
        self.n_steer = 0
        self._sacc = [0.0, 0.0, 0.0]                      # [Σ 実際の舵角×距離, Σ ハンドル×距離, Σ 距離]
        self.imu_agree = 0
        self.imu_disagree = 0
        self.matches = 0
        self.fails = 0
        self._prev = None                                 # (prepare 済みの点, Snapshot)
        self._pending = None
        self._event = threading.Event()
        self._stop = False
        self._thread = None
        if threaded and self.enabled:
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()

    # ---- 入力 ----
    def submit(self, points: np.ndarray | None, snap: Snapshot) -> None:
        """LiDAR の 1 周（車体座標の点）を渡す。スレッドありなら後で計算（前のが終わっていなければ古い方を捨てる）"""
        if not self.enabled:
            return
        if self._thread is None:
            self._process(points, snap)
            return
        with self.lock:
            self._pending = (points, snap)
        self._event.set()

    def close(self) -> None:
        self._stop = True
        self._event.set()

    def _loop(self) -> None:
        while not self._stop:
            self._event.wait(1.0)
            self._event.clear()
            with self.lock:
                job, self._pending = self._pending, None
            if job is not None:
                try:
                    self._process(*job)
                except Exception:   # 学習が失敗しても車の制御には関係させない
                    pass

    # ---- 計算 ----
    def _process(self, points, snap: Snapshot) -> None:
        cur = self.matcher.prepare(points)
        prev = self._prev
        self._prev = (cur, snap) if cur is not None else None
        if prev is None or cur is None:
            return
        pc, ps = prev
        dt = snap.t - ps.t
        if dt <= 0.0 or dt > 0.5:
            return
        ds = snap.model_s - ps.model_s
        guess = (ds, 0.0, 0.0 if snap.imu_yaw is None or ps.imu_yaw is None else _wrap(snap.imu_yaw - ps.imu_yaw))
        m = self.matcher.match(pc, cur, guess)
        with self.lock:
            if m is None:
                self.fails += 1
                return
            self.matches += 1
        self.learn(ps, snap, m)

    def learn(self, ps: Snapshot, s: Snapshot, m: Motion) -> None:
        """前の様子 ps から今の様子 s までに、LiDAR で m だけ動いたと測れたときの学習"""
        c = self.cfg
        ds = s.model_s - ps.model_s
        steady = ps.steady_since <= ps.t - float(c["steady_s"]) and s.steady_since <= ps.t
        imu_d = None if s.imu_yaw is None or ps.imu_yaw is None else _wrap(s.imu_yaw - ps.imu_yaw)
        with self.lock:
            # ジャイロの向きの確認（はっきり曲がっているときだけ）
            if imu_d is not None and abs(m.dyaw) > 0.02 and abs(imu_d) > 0.01:
                if (imu_d > 0) == (m.dyaw > 0):
                    self.imu_agree += 1
                else:
                    self.imu_disagree += 1
            if not steady or abs(s.thr) < 0.01:
                return
            direction = 1 if s.thr > 0 else -1
            # 速さ（ほぼまっすぐのとき）
            if abs(s.steer) < float(c["straight_steer"]) and abs(ds) > 0.003 and (ds > 0) == (direction > 0) \
                    and (m.dx > 0) == (direction > 0):
                acc = self._acc[direction]
                acc[0] += abs(m.dx)
                acc[1] += abs(ds)
                if acc[1] >= float(c["update_dist"]):
                    ratio = min(float(c["scale_max"]), max(float(c["scale_min"]), acc[0] / acc[1]))
                    a = 1.0 if self.n_speed[direction] == 0 else float(c["alpha"])
                    self.scale[direction] += (ratio - self.scale[direction]) * a
                    self.n_speed[direction] += 1
                    self._acc[direction] = [0.0, 0.0]
            # ハンドルの効き（はっきり切っているとき）
            yaw = imu_d if (imu_d is not None and self.imu_ok_sign()) else m.dyaw
            if abs(s.steer) >= float(c["turn_steer"]) and abs(m.dx) > 0.01:
                kappa = yaw / m.dx                                   # 曲がり方（後退でも符号がそろう）
                delta = math.atan(self.L * kappa)
                if (delta > 0) == (s.steer > 0):
                    w = abs(m.dx)
                    self._sacc[0] += abs(delta) * w
                    self._sacc[1] += abs(s.steer) * w
                    self._sacc[2] += w
                    if self._sacc[2] >= float(c["update_dist"]):
                        est = math.degrees(self._sacc[0] / self._sacc[1])
                        est = min(float(c["steer_deg_max"]), max(float(c["steer_deg_min"]), est))
                        a = 1.0 if self.steer_deg is None else float(c["alpha"])
                        self.steer_deg = est if self.steer_deg is None else self.steer_deg + (est - self.steer_deg) * a
                        self.n_steer += 1
                        self._sacc = [0.0, 0.0, 0.0]

    # ---- 出力 ----
    def imu_ok_sign(self) -> bool:
        """ジャイロの向きが LiDAR と合っている（まだ分からないときも True）"""
        return not (self.imu_disagree >= 5 and self.imu_disagree > 2 * self.imu_agree)

    def speed_scale(self, direction: int) -> float:
        """本当の速さ ÷ 換算の速さ（学習が足りない・使わない設定なら 1.0）"""
        if not (self.enabled and self.cfg["apply_speed"]):
            return 1.0
        d = 1 if direction >= 0 else -1
        with self.lock:
            return self.scale[d] if self.n_speed[d] >= int(self.cfg["min_updates"]) else 1.0

    def max_steer_deg(self) -> float:
        """ハンドルをいっぱいに切ったときの舵角 [度]（学習が足りない・使わない設定なら robot.yaml の値）"""
        if not (self.enabled and self.cfg["apply_steer"]):
            return self.base_steer_deg
        with self.lock:
            if self.steer_deg is None or self.n_steer < int(self.cfg["min_updates"]):
                return self.base_steer_deg
            return self.steer_deg

    def info(self, gain_mps: float) -> dict:
        with self.lock:
            total = self.matches + self.fails
            return {
                "speedScaleFwd": round(self.scale[1], 2), "speedScaleRev": round(self.scale[-1], 2),
                "speedLearned": [self.n_speed[1], self.n_speed[-1]],
                "gainFwd": round(gain_mps * self.scale[1], 2),                 # robot.yaml の gain_mps のおすすめ
                "maxSteerDeg": None if self.steer_deg is None else round(self.steer_deg, 1),
                "steerLearned": self.n_steer,
                "imuSignOk": self.imu_ok_sign(),
                "laserOk": None if total == 0 else round(self.matches / total, 2),
                "applied": bool(self.enabled and (self.cfg["apply_speed"] or self.cfg["apply_steer"])),   # 学習した補正を走りに使う
            }


def _wrap(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi
