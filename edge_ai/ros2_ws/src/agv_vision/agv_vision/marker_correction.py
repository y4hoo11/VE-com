"""マーカーで自己位置を補正するかを決める（ROS に頼らない中心部）。

仕様: spec/vehicle-control/marker-localization.feature（VCTRL-100〜109）
ROS とのつなぎ（画像・TF・AMCL・initialpose）は marker_localizer.py が受け持つ。
ここは「補正に使えるマーカーから求めた車体の位置」と「今の推定」を受け取り、
補正するなら補正先の位置を返すだけにする。
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .aruco_core import Pose2D, wrap_angle


@dataclass(frozen=True)
class CorrectionSettings:
    when_quality_below: float = 0.6          # 確からしさがこれ未満なら補正（VCTRL-102）
    when_error_above: float = 0.35           # 位置のずれがこれより大きければ補正 [m]
    when_yaw_error_above_deg: float = 15.0   # 向きのずれがこれより大きければ補正 [度]
    big_jump: float = 1.0                    # これより大きくずれるときは、見間違いかもしれない（VCTRL-104）
    big_jump_frames: int = 3                 # 同じ位置がこの回数求まったら補正
    big_jump_agree: float = 0.3              # 1回目と最後の位置がこれ以内なら「同じ位置」[m]
    big_jump_trust_quality: float = 0.4      # 確からしさがこれ以下なら、大きくずれていても1回で補正（VCTRL-105）
    cooldown_s: float = 3.0                  # 補正の最短間隔（VCTRL-103）
    max_speed: float = 0.35                  # これより速く前後に動いていれば補正しない [m/s]
    max_yaw_rate: float = 0.5                # これより速く向きを変えていれば補正しない [rad/s]

    @classmethod
    def from_cfg(cls, cc) -> "CorrectionSettings":
        """vision.yaml の correction（ROS のパラメータ）から作る。無い項目は既定の値。"""
        kw = {}
        for name, default in cls().__dict__.items():
            if name in cc:
                kw[name] = type(default)(cc[name])
        return cls(**kw)


@dataclass(frozen=True)
class Correction:
    pose: Pose2D          # 補正先（地図の座標）
    error: float          # 位置のずれ [m]（推定を始めるときは 0）
    reason: str           # 自律走行PC の記録に出す説明
    initial: bool = False  # 推定がまだ始まっていなかったので、初めの位置として教える（VCTRL-106）


def average_pose(poses: list[Pose2D]) -> Pose2D:
    """複数のマーカーから求めた位置の平均（向きは単位ベクトルの平均。VCTRL-101）"""
    n = len(poses)
    x = sum(p.x for p in poses) / n
    y = sum(p.y for p in poses) / n
    th = math.atan2(sum(math.sin(p.theta) for p in poses), sum(math.cos(p.theta) for p in poses))
    return Pose2D(x, y, th)


def localization_quality(cov) -> float:
    """自分の位置の推定の不確かさ（AMCL の共分散 6x6）→ 0〜1 の確からしさ。
    agv_navigation の mission_manager.loc_quality と同じ式（定期報告の locQuality）。"""
    sxy = math.sqrt(max(0.0, cov[0]) + max(0.0, cov[7]))
    syaw = math.sqrt(max(0.0, cov[35]))
    return 1.0 / (1.0 + (sxy / 0.20) ** 2 + (syaw / 0.35) ** 2)


def correction_covariance(cov_xy: float, cov_deg: float) -> list[float]:
    """補正した位置の不確かさ（initialpose の共分散 6x6）"""
    cov = [0.0] * 36
    cov[0] = cov[7] = float(cov_xy) ** 2
    cov[35] = math.radians(float(cov_deg)) ** 2
    return cov


@dataclass
class MarkerCorrector:
    """補正するかを決める。直前の補正の時刻と、大きくずれた位置の数え（VCTRL-104）を持つ。"""
    settings: CorrectionSettings = field(default_factory=CorrectionSettings)
    last_correction_at: float = -math.inf
    jump_poses: list[Pose2D] = field(default_factory=list)

    def decide(self, marker_poses: list[Pose2D], *, pose_then: Pose2D | None, pose_now: Pose2D | None,
               estimation_started: bool, quality: float, speed: float, yaw_rate: float,
               now: float) -> Correction | None:
        """
        marker_poses        補正に使えるマーカー（VCTRL-100）から求めた車体の位置
        pose_then/pose_now  撮影した時刻と今の、推定の位置（推定が無ければ None）
        estimation_started  自分の位置の推定の結果を一度でも受け取ったか
        quality             自己位置の確からしさ（0〜1）
        speed, yaw_rate     前後の速さ [m/s]・向きを変える速さ [rad/s]
        now                 今の時刻 [秒]
        """
        s = self.settings
        if not marker_poses:
            return None
        seen = average_pose(marker_poses)
        if pose_then is None or pose_now is None:
            # 推定がまだ始まっていない → マーカーから求めた位置を初めの位置にする（VCTRL-106）
            if estimation_started:
                return None
            return self._done(Correction(seen, 0.0, "初期位置（AMCL 未初期化）", initial=True), now)
        # 撮影した時刻の推定とのずれを、今の推定に足す（映像の遅れの分を埋める）
        dx, dy, dth = seen.x - pose_then.x, seen.y - pose_then.y, wrap_angle(seen.theta - pose_then.theta)
        err = math.hypot(dx, dy)
        target = Pose2D(pose_now.x + dx, pose_now.y + dy, wrap_angle(pose_now.theta + dth))
        if abs(speed) > s.max_speed or abs(yaw_rate) > s.max_yaw_rate:
            return None
        need = (quality < s.when_quality_below or err > s.when_error_above
                or abs(math.degrees(dth)) > s.when_yaw_error_above_deg)
        if not need or now - self.last_correction_at < s.cooldown_s:
            return None
        if err > s.big_jump and quality > s.big_jump_trust_quality:
            # 大きくずれる → 見間違いかもしれない。同じ位置が big_jump_frames 回求まったら信じる
            self.jump_poses.append(target)
            n = s.big_jump_frames
            if len(self.jump_poses) < n:
                return None
            a, b = self.jump_poses[-1], self.jump_poses[-n]
            self.jump_poses.clear()
            if math.hypot(a.x - b.x, a.y - b.y) > s.big_jump_agree:
                return None
        else:
            self.jump_poses.clear()
        why = f"ずれ {err:.2f}m / {math.degrees(dth):.0f}°, 確からしさ {quality:.2f}"
        return self._done(Correction(target, err, why), now)

    def _done(self, c: Correction, now: float) -> Correction:
        self.last_correction_at = now
        return c
