"""ラズパイの安全ガード。Nav2 から来た走行指令（/cmd_vel）を、ESP32 に渡す前にチェックする。

Nav2 にも障害物回避はあるが、こちらはラズパイだけで完結する「最後の砦」。
Wi-Fi が切れても PC1 が固まっても、ここで止まる。

- 進む方向（前進なら前, 後退なら後ろ）に障害物が近ければ止める / 減速する
- ハンドルを切っているときは、曲がっていく先（円弧）を調べる
- さらにハンドルを切っているときだけ、切っている側の「斜め前」（後退なら斜め後ろ）に範囲を足し、
  そこに物があれば止める（円弧の帯の少し外にある物に、車の角が当たらないように。2026-12-09 から）
- 止まった状態が長く続いたら Web に「BLOCKED」と知らせる（障害物がどけば自動で再開）
- 止まる距離には、LiDAR で測った「物までの距離が縮む速さ」（実際に近づく速さ）から計算した分も足す
  （余裕 + 速さ × 遅れ + 速さ² / (2 × ブレーキの減速)。速さの換算 gain_mps が外れていても効くように。2026-12-11 から）
  止まる・減速を始める距離の式は guard_distances の 1 か所だけ。marker_check も同じ式で止める所を決める（2026-12-18 から）
- 人が手で操縦しているとき（manual）だけ: 障害物で止まったあと、同じ向きにアクセルを creep_after_s 秒
  押し続けたら、ゆっくり（creep_speed）だけ進ませる（狭い所から抜け出すため。2026-12-09 から）。
  それでも物まで creep_min_distance を切ったら止める。Nav2 の自動運転では使わない
- LiDAR が止まっている・PC1 (Nav2) から指令が来ない → 止める
- 緊急停止（Web のボタン・車体のボタン）はラッチ（解除操作まで動かない）
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field

import numpy as np

CLEAR, SLOW, HOLD, BLOCKED, ESTOP, NO_LIDAR, NO_COMMAND, CREEP = (
    "CLEAR", "SLOW", "HOLD", "BLOCKED", "ESTOP", "NO_LIDAR", "NO_COMMAND", "CREEP")


def path_clearance(points: np.ndarray, curvature: float, half_width: float, front_offset: float,
                   reverse: bool = False, max_dist: float = 5.0) -> float:
    """車体がこのまま（曲率 curvature で）進んだとき、何 m 先で障害物にぶつかるか。
    （ai_server/agv_ai/scan_utils.py と同じ計算）"""
    if points is None or len(points) == 0:
        return max_dist
    x = points[:, 0].copy()
    y = points[:, 1]
    if reverse:
        x = -x
        curvature = -curvature
    if abs(curvature) < 1e-3:
        m = (x > 0) & (np.abs(y) <= half_width)
        if not m.any():
            return max_dist
        return float(max(0.0, x[m].min() - front_offset))
    R = 1.0 / curvature
    rho = np.hypot(x, y - R)
    lateral = np.abs(rho - abs(R))
    ang = np.mod(np.arctan2(x, (R - y) * math.copysign(1.0, R)), 2 * math.pi)
    m = (lateral <= half_width) & (ang > 0) & (ang < math.pi)
    if not m.any():
        return max_dist
    return float(max(0.0, min(max_dist, (ang[m] * abs(R)).min() - front_offset)))


def corner_zone_hit(points: np.ndarray, steer: float, reverse: bool, front_offset: float, body_half_width: float,
                    ahead: float, side: float, min_steer: float, full_steer: float) -> tuple[float, int] | None:
    """ハンドルを切っている側の斜め前（後退なら斜め後ろ）の範囲に物があるか。
    範囲: 車の前端から前へ ahead、横は車の中心線から「車幅の半分 + side」まで（切っている側だけ）。
    大きさはハンドルの量に合わせる（full_steer で最大、min_steer より小さければ範囲なし）。
    戻り値: (前端から物までの距離 [m], 側 +1 = 左 / -1 = 右) か None"""
    if points is None or len(points) == 0 or abs(steer) < min_steer or ahead <= 0.0:
        return None
    k = min(1.0, abs(steer) / max(1e-3, full_steer))
    x = points[:, 0]
    y = points[:, 1]
    if reverse:
        x = -x
    # 曲がっていく側（path_clearance と同じ向き。後退でハンドル左なら、車のお尻は右へ回る）
    turn = math.copysign(1.0, steer) * (-1.0 if reverse else 1.0)
    d = x - front_offset
    lat = y * turn
    m = (d > -0.02) & (d <= ahead * k) & (lat >= 0.0) & (lat <= body_half_width + side * k)
    if not m.any():
        return None
    return float(max(0.0, d[m].min())), int(turn)


def guard_distances(p: dict, throttle: float, steer: float, approach: float) -> tuple[float, float, float]:
    """安全ガードの「止まる距離」「減速を始める距離」[m]（車の前端（後退なら後端）から、進む先の物まで）。
    p: SafetyGuard.params() と同じ形（stop_distance・slow_distance・speed_gain・curve_scale・approach_latency_s・brake_decel）。
    approach: LiDAR で測った、物に近づく速さ [m/s]（0 なら足さない）。戻り値: (stop_d, slow_d, k_curve)
    SafetyGuard.evaluate はこれで判断する。marker_check も同じ式で止める所を決める（測るときと運行で同じ決まりにする。2026-12-18 から）"""
    stop0, slow0 = float(p["stop_distance"]), float(p["slow_distance"])
    gain = float(p["speed_gain"])
    # ハンドルを切るほど距離を短くする（小さく回るとき、横の壁まで「進む先」に入って止まりすぎるため）
    k_curve = 1.0 - (1.0 - float(p["curve_scale"])) * abs(steer)
    stop_d = (stop0 + gain * abs(throttle)) * k_curve
    slow_d = (slow0 + gain * abs(throttle)) * k_curve
    # 実際に近づく速さから、止まるのに要る距離（遅れの間に進む分 + ブレーキで止まるまでの分）を足す
    if approach > 0.0:
        need = stop0 * k_curve + approach * float(p["approach_latency_s"]) \
            + approach * approach / (2.0 * max(0.1, float(p["brake_decel"])))
        if need > stop_d:
            slow_d = max(slow_d, need + (slow0 - stop0) * k_curve)
            stop_d = need
    return stop_d, slow_d, k_curve


@dataclass
class SafetyResult:
    steer: float
    throttle: float
    state: str
    reason: str = ""
    clearance: float = 5.0
    events: list[dict] = field(default_factory=list)   # Web に通知する emergency
    approach: float = 0.0                              # LiDAR で測った、物に近づく速さ [m/s]


class SafetyGuard:
    def __init__(self, cfg):
        self.body_half_width = float(cfg.get("robot_width", 0.19)) / 2.0
        self.half_width = self.body_half_width + float(cfg.get("side_margin", 0.05))
        self.half_length = float(cfg.get("robot_length", 0.42)) / 2.0
        self.wheelbase = float(cfg.get("wheelbase", 0.257))
        self.max_steer = math.radians(float(cfg.get("max_steer_deg", 25.0)))
        self.stop_d = float(cfg.get("stop_distance", 0.22))
        self.speed_gain = float(cfg.get("speed_gain", 0.35))
        self.slow_d = float(cfg.get("slow_distance", 0.55))
        # 減速を始める距離と止まる距離の差（設定の「障害物の距離」が届いても、この差は保つ。set_obstacle_distance）
        self._slow_gap = max(0.0, self.slow_d - self.stop_d)
        self.escalate_s = float(cfg.get("block_escalate_s", 15))
        self.require_lidar = bool(cfg.get("require_lidar", True))
        self.lidar_timeout = float(cfg.get("lidar_timeout_s", 0.6))
        self.drive_timeout = float(cfg.get("drive_timeout_s", 0.5))
        self.max_thr = float(cfg.get("max_throttle", 0.6))
        self.curve_scale = float(cfg.get("curve_scale", 1.0))
        # ハンドルを切ったときだけ見る「斜め前」の範囲（0 で使わない）
        self.corner_ahead = float(cfg.get("corner_ahead", 0.35))
        self.corner_side = float(cfg.get("corner_side", 0.20))
        self.corner_min_steer = float(cfg.get("corner_min_steer", 0.1))
        self.corner_full_steer = float(cfg.get("corner_full_steer", 0.6))
        # 手で操縦しているときの「ゆっくり進む」（creep_after_s が 0 なら使わない）
        self.creep_after = float(cfg.get("creep_after_s", 5.0))
        self.creep_thr = float(cfg.get("creep_throttle", 0.1))      # RobotCore が creep_speed [m/s] から計算して入れる
        self.creep_min_d = float(cfg.get("creep_min_distance", 0.05))
        # 減速しても、これより弱いスロットルにはしない（モーターが回らなくなり「回る→止まる」を繰り返すため。
        # RobotCore が speed_model の min_speed から計算して入れる。0 なら下限なし）。2026-12-10 から
        self.min_thr = float(cfg.get("min_throttle", 0.0))
        # 実際に近づく速さ（LiDAR の距離の縮み方）で、止まる距離を延ばす（approach_window_s が 0 なら使わない）
        self.approach_window = float(cfg.get("approach_window_s", 0.5))   # この秒数の間の縮み方で速さを出す
        self.approach_latency = float(cfg.get("approach_latency_s", 0.25))  # 気づいてからブレーキが効くまでの遅れ [s]
        self.brake_decel = float(cfg.get("brake_decel", 1.5))             # ブレーキの減速 [m/s²]（ブレーキの実験で合わせる）
        self._appr: deque[tuple[float, float]] = deque()                  # (LiDAR の時刻, 進む先の距離)
        self._appr_dir = 0
        self._creep_since: float | None = None    # 障害物で止まって、同じ向きに押し続けはじめた時刻
        self._creep_dir = 0
        self._creep_clear: float | None = None

        self.estop_latched = False
        self.estop_reason = ""
        self.estop_code = ""
        self.state = CLEAR
        self._hold_since: float | None = None
        self._clear_since: float | None = None
        self._blocked_reported = False
        self._no_lidar_since: float | None = None
        self._lidar_reported = False
        self._comm_reported = False
        self._last_moving_cmd = 0.0

    def set_obstacle_distance(self, distance: float) -> None:
        """運行管理システムの設定「障害物検知で減速・停止を始める距離」（SETTINGS-108）を効かせる。
        止まる距離（stop_distance）をこの値にし、減速を始める距離（slow_distance）は、robot.yaml の2つの差を保って動かす
        （robot.yaml が 0.45・1.2 なら、0.60 のとき 0.60・1.35）。速さに応じて足す分（speed_gain・近づく速さ）は今まで通り"""
        self.stop_d = float(distance)
        self.slow_d = self.stop_d + self._slow_gap

    def params(self) -> dict:
        """止まる・減速を始める距離の計算に使う、今の値（Web の設定で stop_distance が変わっていれば、変わったあとの値）。
        agv/safety に載せて、marker_check が同じ計算をするのに使う（2026-12-18 から）"""
        return {"stop_distance": self.stop_d, "slow_distance": self.slow_d, "speed_gain": self.speed_gain,
                "curve_scale": self.curve_scale, "approach_latency_s": self.approach_latency,
                "brake_decel": self.brake_decel, "approach_window_s": self.approach_window,
                "half_length": self.half_length}

    def distances(self, throttle: float, steer: float, approach: float) -> tuple[float, float, float]:
        """今の値で、止まる距離・減速を始める距離を出す（evaluate もこれを使う）。戻り値: (stop_d, slow_d, k_curve)"""
        return guard_distances(self.params(), throttle, steer, approach)

    def latch_estop(self, code: str, reason: str) -> None:
        self.estop_latched = True
        self.estop_code = code
        self.estop_reason = reason

    def clear_estop(self) -> None:
        self.estop_latched = False
        self.estop_reason = ""
        self.estop_code = ""

    def approach_speed(self, scan_time: float, clearance: float, direction: int) -> float:
        """進む先の物までの距離が、1 秒あたりどれだけ縮んでいるか（= 実際に近づく速さ [m/s]）。
        LiDAR の新しいデータが来たときだけ記録する。向きが変わった・物が急に現れた（距離が 0.3m 以上とんだ）ときは数え直し"""
        if self.approach_window <= 0.0:
            return 0.0
        if direction != self._appr_dir:
            self._appr.clear()
            self._appr_dir = direction
        if clearance >= 4.9:                      # 進む先に何も見えない
            self._appr.clear()
            return 0.0
        if not self._appr or scan_time > self._appr[-1][0] + 1e-6:
            if self._appr and abs(clearance - self._appr[-1][1]) > 0.3:
                self._appr.clear()
            self._appr.append((scan_time, clearance))
        while self._appr and scan_time - self._appr[0][0] > self.approach_window:
            self._appr.popleft()
        if len(self._appr) < 2:
            return 0.0
        (t0, c0), (t1, c1) = self._appr[0], self._appr[-1]
        if t1 - t0 < 0.2:
            return 0.0
        return max(0.0, min(3.0, (c0 - c1) / (t1 - t0)))

    def _creep_reset(self) -> None:
        self._creep_since = None
        self._creep_dir = 0
        self._creep_clear = None

    def _creep_track(self, now: float, throttle: float, manual: bool, blocked: bool) -> float | None:
        """障害物で止まってから、同じ向きに押し続けている秒数（手で操縦していないとき・押していないときは None）"""
        d = 0 if abs(throttle) < 0.01 else (1 if throttle > 0 else -1)
        if not manual or d == 0 or d != self._creep_dir:
            self._creep_reset()
            self._creep_dir = d if manual else 0
        if not manual or d == 0:
            return None
        if blocked:
            self._creep_clear = None
            if self._creep_since is None:
                self._creep_since = now
            return now - self._creep_since
        # 障害物が見えなくなった: 1 秒続いたら数え直し（次の障害物ではまた creep_after_s 待つ）
        if self._creep_since is not None:
            if self._creep_clear is None:
                self._creep_clear = now
            elif now - self._creep_clear > 1.0:
                self._creep_since = None
                self._creep_clear = None
        return None

    def _blocked(self, now: float, steer: float, throttle: float, manual: bool, dist: float, reason: str,
                 clearance: float, events: list[dict]) -> SafetyResult:
        """障害物で止める。手で操縦していて、同じ向きに creep_after_s 秒押し続けたら、ゆっくりだけ進ませる"""
        held = self._creep_track(now, throttle, manual, True)
        if held is None or self.creep_after <= 0.0:
            return SafetyResult(steer, 0.0, HOLD, reason, clearance, events)
        if held < self.creep_after:
            left = math.ceil(self.creep_after - held)
            return SafetyResult(steer, 0.0, HOLD, f"{reason}（あと {left} 秒押し続けると、ゆっくり進む）", clearance, events)
        if dist <= self.creep_min_d:
            return SafetyResult(steer, 0.0, HOLD, f"{reason}（近すぎるので進めない）", clearance, events)
        thr = math.copysign(min(abs(throttle), self.creep_thr), throttle)
        return SafetyResult(steer, thr, CREEP, f"{reason}（ゆっくり進んでいる）", clearance, events)

    def evaluate(self, now: float, steer: float, throttle: float, cmd_time: float,
                 points: np.ndarray | None, scan_time: float,
                 last_cmd_moving: bool | None = None, manual: bool = False) -> SafetyResult:
        """last_cmd_moving: 最後に届いた指令が「走れ」だったか。
        Nav2 は目的地に着くと速度 0 を送ってから送信をやめるので、
        「止まれ」の後に指令が来なくなるのは正常（COMM_LOST にしない）。
        manual: 人が手で操縦している（drive_window・Web・wasd_teleop の合図が届いている）か"""
        events: list[dict] = []
        throttle = max(-self.max_thr, min(self.max_thr, throttle))
        steer = max(-1.0, min(1.0, steer))

        if self.estop_latched:
            self._creep_reset()
            self._appr.clear()
            return self._finish(SafetyResult(0.0, 0.0, ESTOP, self.estop_reason), now)

        # PC1 からの指令が途切れた
        if now - cmd_time > self.drive_timeout:
            self._creep_reset()
            was_moving = (now - self._last_moving_cmd < self.drive_timeout + 1.0) if last_cmd_moving is None \
                else (last_cmd_moving and now - cmd_time < self.drive_timeout + 1.0)
            if not self._comm_reported and was_moving:
                self._comm_reported = True
                events.append({"code": "COMM_LOST", "reason": "走行中に PC1 (Nav2) からの指令が途切れたため停止しました", "source": "pi"})
            return self._finish(SafetyResult(0.0, 0.0, NO_COMMAND, "指令待ち", events=events), now)
        self._comm_reported = False
        if abs(throttle) > 0.01:
            self._last_moving_cmd = now

        # LiDAR が止まっている
        if self.require_lidar and (points is None or now - scan_time > self.lidar_timeout):
            self._creep_reset()
            if self._no_lidar_since is None:
                self._no_lidar_since = now
            if not self._lidar_reported and now - self._no_lidar_since > 2.0:
                self._lidar_reported = True
                events.append({"code": "LIDAR_FAIL", "reason": "LiDAR のデータが来ないため走行できません", "source": "pi"})
            return self._finish(SafetyResult(steer, 0.0, NO_LIDAR, "LiDAR データなし", events=events), now)
        self._no_lidar_since = None
        self._lidar_reported = False

        if abs(throttle) < 0.01:
            self._creep_reset()
            self._appr.clear()
            return self._finish(SafetyResult(steer, 0.0, CLEAR, events=events), now)

        reverse = throttle < 0
        curv = math.tan(steer * self.max_steer) / self.wheelbase
        clearance = path_clearance(points, curv, self.half_width, self.half_length, reverse=reverse)
        appr = self.approach_speed(scan_time, clearance, -1 if reverse else 1)
        stop_d, slow_d, k_curve = self.distances(throttle, steer, appr)
        side = "後方" if reverse else "前方"
        corner = corner_zone_hit(points, steer, reverse, self.half_length, self.body_half_width, self.corner_ahead,
                                 self.corner_side, self.corner_min_steer, self.corner_full_steer)
        if corner is not None:
            dist, turn = corner
            where = ("左" if turn > 0 else "右") + ("斜め後ろ" if reverse else "斜め前")
            return self._finish(self._blocked(now, steer, throttle, manual, min(clearance, dist), f"{where}に障害物 {dist:.2f}m",
                                              min(clearance, dist), events), now)
        speed_note = f"（近づく速さ {appr:.2f}m/s）" if appr >= 0.05 else ""
        if clearance <= stop_d:
            res = self._blocked(now, steer, throttle, manual, clearance, f"{side}障害物 {clearance:.2f}m{speed_note}",
                                clearance, events)
            res.approach = appr
            return self._finish(res, now)
        self._creep_track(now, throttle, manual, False)
        if clearance < slow_d:
            span = max(1e-3, (self.slow_d - self.stop_d) * k_curve)
            k = max(0.4, min(1.0, (clearance - stop_d) / span))
            # もともと一番遅い速さなら、それ以上は弱めない（弱めるとモーターが止まってしまう）
            slowed = max(abs(throttle) * k, min(abs(throttle), self.min_thr))
            res = SafetyResult(steer, math.copysign(slowed, throttle), SLOW, f"{side}障害物で減速 {clearance:.2f}m{speed_note}",
                               clearance, events)
        else:
            res = SafetyResult(steer, throttle, CLEAR, "", clearance, events)
        res.approach = appr
        return self._finish(res, now)

    def _finish(self, res: SafetyResult, now: float) -> SafetyResult:
        # HOLD が長く続いたら BLOCKED として一度だけ通知
        if res.state == HOLD:
            self._clear_since = None
            if self._hold_since is None:
                self._hold_since = now
            if now - self._hold_since > self.escalate_s:
                res.state = BLOCKED
                if not self._blocked_reported:
                    self._blocked_reported = True
                    res.events.append({"code": "BLOCKED", "source": "lidar",
                                       "reason": f"{res.reason} のため {self.escalate_s:.0f} 秒以上停止中",
                                       "distance_mm": int(res.clearance * 1000)})
        elif res.state in (CLEAR, SLOW):
            if self._clear_since is None:
                self._clear_since = now
            if now - self._clear_since > 1.0:
                self._hold_since = None
                self._blocked_reported = False
        self.state = res.state
        return res


def safety_publish_key(state: str, reason: str, throttle: float) -> tuple:
    """agv/safety を知らせ直すかを決める値（safety_should_publish で前と比べる）。状態・理由の最初の語に加えて、
    安全ガードがスロットルを変えている間（SLOW・CREEP）だけ、出すスロットル（0.001 の単位）も入れる。
    減速中はスロットルが LiDAR のたびに変わるので、marker_check が各時点で実際に出したスロットルを知れるようにする。
    ふだんの走行（CLEAR）では、Nav2 の指令でスロットルが細かく変わっても知らせ直さない（2026-12-18 から）"""
    thr = round(float(throttle), 3) if state in (SLOW, CREEP) else None
    return (state, reason.split(" ")[0] if reason else "", thr)


THROTTLE_ONLY_MIN_S = 0.1   # スロットルだけが変わったときは、この秒数より短い間隔では知らせない


def safety_should_publish(prev_key: tuple | None, prev_t: float, key: tuple, now: float, force: bool = False) -> bool:
    """agv/safety を今知らせるか。状態・理由が変わったらすぐ。減速中にスロットルだけが変わったら 0.1 秒に 1 回まで。
    何も変わらなければ 1 秒に 1 回"""
    if force or prev_key is None or key[:2] != prev_key[:2]:
        return True
    if key != prev_key:
        return now - prev_t >= THROTTLE_ONLY_MIN_S - 1e-6   # 時刻の引き算の丸めで 0.0999… になっても知らせる
    return now - prev_t >= 1.0
