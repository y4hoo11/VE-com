"""速さの指令 → スロットル → ESC のパルス幅 の途中の値を、ログ・robot_info に出す（2026-12-18 から）。

今までは走った結果しか分からず、ラズパイが何‰を送り、ESP32 が何 µs のパルスを出したかが見えなかった。
RobotCore.step が 1 回ごとに DriveChain を残し、serial_bridge（robot_node_base.py）がここの関数でログと robot_info に出す。
走り方は何も変えない（見るだけ）。ROS はいらない。

途中の値（ラズパイの中の順番）:
  1. cmd_v      受けた速さの指令 [m/s]（Nav2・Web の手動操縦・marker_check などの cmd_vel）
  2. speed      走りながらの自動補正（autocal）で直し、speed_model.min_speed まで引き上げた速さ [m/s]
  3. thr_conv   速さの換算（deadband + speed / gain_mps。後退は reverse_scale）で出したスロットル
  4. thr_guard  安全ガード（減速・ゆっくり進む）のあと
  5. thr_out    いちばん弱いスロットル（speed_model.min_throttle）をかけたあと = ESP32 へ送る値
  6. sent_pm    ESP32 へ送る ‰（protocol.drive と同じ丸め）
  7. パルス     ESP32 のパラメータで計算した µs（esc_pulse.py。パラメータが読めていなければ出さない）
"""
from __future__ import annotations

from dataclasses import dataclass

from .esc_pulse import explain


@dataclass
class DriveChain:
    cmd_v: float
    speed: float
    thr_conv: float
    thr_guard: float
    thr_out: float

    @property
    def sent_pm(self) -> int:
        """ESP32 へ送る ‰（protocol.drive と同じ）"""
        return int(round(max(-1.0, min(1.0, self.thr_out)) * 1000))


def describe(c: DriveChain, esc: dict | None) -> dict:
    """robot_info の "drive" に入れる値（esc = esc_pulse.parse_params の値。None ならパルスは出さない）"""
    d = {"cmdV": round(c.cmd_v, 3), "speed": round(c.speed, 3), "thrConv": round(c.thr_conv, 3),
         "thrGuard": round(c.thr_guard, 3), "thrOut": round(c.thr_out, 3), "sentPm": c.sent_pm}
    if esc is not None:
        d["esc"] = explain(c.sent_pm, esc).to_dict()
    return d


def log_line(c: DriveChain, esc: dict | None) -> str:
    """ログの 1 行。例:
    走る: 指令 0.050 m/s → 引き上げ 0.080 m/s → 換算 0.093 → 安全ガード後 0.093 → 下限後 0.093 → ESP32 へ +93‰
    → 約 1418 µs（車の前進・esc_rev_us（thr_invert 1 のため、車の前進はこちら））"""
    head = "走る" if c.sent_pm else "止める"   # 止める = 指令が 0、または安全ガードが止めた
    s = (f"{head}: 指令 {c.cmd_v:.3f} m/s → 引き上げ {c.speed:.3f} m/s → 換算 {c.thr_conv:.3f}"
         f" → 安全ガード後 {c.thr_guard:.3f} → 下限後 {c.thr_out:.3f} → ESP32 へ {c.sent_pm:+d}‰")
    if esc is None:
        return s + "（ESP32 のパラメータが読めていないので、パルス幅は分からない）"
    o = explain(c.sent_pm, esc)
    if o.pm == 0:
        return s + f" → {o.us} µs（止まる）"
    clip = f"。max_thr {esc['max_thr']}‰ で {o.pm:+d}‰ に切られる" if o.clipped else ""
    return s + f" → 約 {o.us} µs（車の{o.direction}・{o.param_text()}{clip}）"


class ChainLog:
    """ログに出すかを決める。走っている間、値が変わったときだけ、1 秒に 1 回まで。止まったら 1 回だけ"""

    def __init__(self, min_interval_s: float = 1.0):
        self.min_interval = float(min_interval_s)
        self._key = None
        self._t = -1e9

    def check(self, c: DriveChain | None, now: float) -> bool:
        key = None if c is None else (c.sent_pm, round(c.cmd_v, 3))
        if key == self._key:
            return False
        if key is not None and now - self._t < self.min_interval:
            return False   # 変わったが、まだ 1 秒たっていない（次の周期でもう一度見る）
        self._key, self._t = key, now
        return True


def guard_input(c: DriveChain | None) -> float:
    """安全ガードが判断に使ったスロットル（換算の出口 thr_conv。自動補正の後・min_throttle で上げる前）。
    agv/safety の "thrIn" に載せ、marker_check が安全ガードと同じスロットルで止める所を出す（2026-12-18 から）。
    走っていないとき（指令待ち・緊急停止）は 0"""
    return round(c.thr_conv, 3) if c is not None else 0.0
