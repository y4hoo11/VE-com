"""ROS の速度指令（/cmd_vel）と TT-02 のステア・スロットルの変換、およびオドメトリ（自分の動きの積算）。

ROS（Nav2）は「前に v [m/s] で進みながら ω [rad/s] で回れ」という形（geometry_msgs/Twist）で指令を出す。
TT-02 は車（アッカーマン）なので、その場で回ることはできない。自転車モデルで舵角に直す:

    ω = v · tan(δ) / L      →      δ = atan(L · ω / v)
    （L = ホイールベース, δ = 前輪の舵角。後退中 v < 0 でも同じ式で正しい向きになる）

スロットルは「速度モデル」で決める（エンコーダが無いので、実測した係数で速度に直す）:

    v = gain · (|throttle| − deadband)    （|throttle| > deadband のとき）

deadband はマイナスにもできる（2026-12-18 から）。実機の TT-02 は、ESC が動き出したとたんに約 0.9 m/s 出て、
そこからスロットルにほぼ比例して速くなる（marker_check の実測: +10‰ で 0.90 m/s、+87‰ で 1.50 m/s）。
deadband をマイナスにすると、この「動き出しの速さ gain × (−deadband)」を表せる。スロットル 0 はいつも止まる。

オドメトリ（/odom と TF odom→base_link）は、ESP32 が「実際に出したスロットル」と IMU のヨー角から作る。
"""
from __future__ import annotations

import math
from dataclasses import dataclass


def _clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else hi if x > hi else x


def wrap_angle(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


class SpeedModel:
    """スロットル（-1〜1）と速度 [m/s] の変換。gain は teleop で一定スロットルで走らせて実測する。"""

    def __init__(self, cfg):
        self.deadband = float(cfg.get("deadband", 0.06))
        self.gain = float(cfg.get("gain_mps", 2.4))
        self.min_speed = float(cfg.get("min_speed", 0.12))   # これより遅い指令は、この速さに引き上げる（止まってしまうため）
        # 後退は前進のこの割合の速さにする（アクセルの「遊び」より上の分をこの倍にする。1.0 = 前進と同じ）。2026-12-11 から
        self.reverse_scale = float(cfg.get("reverse_scale", 1.0))

    def thr_to_speed(self, thr: float) -> float:
        a = abs(thr)
        if a < 1e-6 or a <= self.deadband:      # deadband がマイナスでも、スロットル 0 は止まる
            return 0.0
        return math.copysign(self.gain * (a - self.deadband), thr)

    def raise_speed(self, v: float) -> float:
        """min_speed より遅い指令を min_speed に引き上げた速さ（ほぼ 0 の指令は 0 = 止まる）"""
        if abs(v) < 0.01:
            return 0.0
        return math.copysign(max(abs(v), self.min_speed), v)

    def speed_to_thr(self, v: float) -> float:
        v = self.raise_speed(v)
        if v == 0.0:
            return 0.0
        return math.copysign(min(1.0, self.deadband + abs(v) / self.gain), v)

    def drive_thr(self, v: float) -> float:
        """走らせるときのスロットル。後退は reverse_scale の割合の速さにする
        （min_speed の引き上げより後でかけるので、前進のいちばん遅い速さより遅く後退できる。
        いちばん弱いスロットル min_throttle は、ここではなく RobotCore.step の出口でかける）"""
        thr = self.speed_to_thr(v)
        if thr < 0 and self.reverse_scale != 1.0:
            thr = -(self.deadband + (abs(thr) - self.deadband) * self.reverse_scale)
        return thr


def floor_throttle(thr: float, floor: float) -> float:
    """走らせるスロットル thr（-1〜1）を、いちばん弱いスロットル floor より弱くしない。0（止まる）はそのまま。
    弱すぎると TT-02 のモーターは回らずに電流だけ流れて焼けてしまう（2026-12-16 から）"""
    if abs(thr) < 1e-6 or abs(thr) >= floor:
        return thr
    return math.copysign(floor, thr)


STEER_ONLY_FULL_W = 0.5   # 止まっているときの回転指令 [rad/s]。これ以上でハンドルいっぱい


class CmdVelConverter:
    """Twist (v, ω) → (steer -1〜1 [+が左], throttle -1〜1 [+が前進])"""

    def __init__(self, vehicle_cfg, speed_model: SpeedModel):
        self.L = float(vehicle_cfg.get("wheelbase", 0.257))
        self.max_steer = math.radians(float(vehicle_cfg.get("max_steer_deg", 25.0)))
        self.speed = speed_model
        self.last_steer = 0.0
        # 走りながら学習した補正（autocal.py）。speed_scale(向き) = 本当の速さ ÷ 換算の速さ
        self.speed_scale = None
        self.last_speed = 0.0   # 最後に換算した速さ（自動補正で直し、min_speed まで引き上げたあと）[m/s]。ログ用

    def set_max_steer_deg(self, deg: float) -> None:
        self.max_steer = math.radians(float(deg))

    def convert(self, v: float, w: float) -> tuple[float, float]:
        self.last_speed = 0.0
        if abs(v) < 0.01:
            # その場旋回はできない。回転の指令だけ来たら、ハンドルだけ切って待つ（止まる）
            # 回転 0.5 rad/s 以上でハンドルいっぱい。それより小さければその割合だけ切る（WASD の少しずつ切る操作用）
            if abs(w) > 0.05:
                self.last_steer = _clamp(w / STEER_ONLY_FULL_W, -1.0, 1.0)
            return self.last_steer, 0.0
        delta = math.atan(self.L * w / v)
        steer = _clamp(delta / self.max_steer, -1.0, 1.0)
        self.last_steer = steer
        if self.speed_scale is not None:
            v = v / max(0.1, float(self.speed_scale(1 if v > 0 else -1)))   # 本当に v で走るスロットルにする
        self.last_speed = self.speed.raise_speed(v)
        return steer, self.speed.drive_thr(v)

    def curvature(self, steer: float) -> float:
        return math.tan(steer * self.max_steer) / self.L


@dataclass
class OdomState:
    x: float = 0.0
    y: float = 0.0
    yaw: float = 0.0
    v: float = 0.0        # [m/s]（前進が +）
    w: float = 0.0        # [rad/s]（反時計回りが +）
    distance: float = 0.0  # 走った距離の合計 [m]


class WheelOdometry:
    """ESP32 のテレメトリ（20Hz）からオドメトリを積算する。

    - 速度: エンコーダがあればエンコーダ、無ければ「実際に出したスロットル」から速度モデルで推定
            （ESC とモーターの遅れを 1 次遅れ tau_s で再現する）
    - 向き: IMU のヨー角の差分（IMU が壊れているときは舵角から計算）
    """

    def __init__(self, vehicle_cfg, speed_model: SpeedModel, tau_s: float = 0.25, ticks_per_meter: float = 0.0,
                 stop_tau_s: float | None = None):
        self.L = float(vehicle_cfg.get("wheelbase", 0.257))
        self.max_steer = math.radians(float(vehicle_cfg.get("max_steer_deg", 25.0)))
        self.speed = speed_model
        self.tau = max(0.0, float(tau_s))
        # 遅くなるとき（止まる・減速）の遅れ。ESP32 は前進中に止まれが来るとブレーキをかけるので、加速より短い（2026-12-18 から）
        self.stop_tau = self.tau if stop_tau_s is None else max(0.0, float(stop_tau_s))
        self.ticks_per_m = float(ticks_per_meter or 0.0)
        self.state = OdomState()
        self._last: dict | None = None
        self._v_model = 0.0
        # 自動の補正（autocal.py）用
        self.speed_scale = None         # speed_scale(向き) = 本当の速さ ÷ 換算の速さ（None なら補正しない）
        self.model_s = 0.0              # 換算で進んだ距離の合計（補正前。前進が +）[m]
        self.last_steer = 0.0
        self.last_thr = 0.0
        self.steady_since = 0.0         # ハンドル・スロットルが最後に変わった時刻
        self.imu_ok = False

    def set_max_steer_deg(self, deg: float) -> None:
        self.max_steer = math.radians(float(deg))

    def reset(self) -> None:
        self.state = OdomState()
        self._last = None
        self._v_model = 0.0

    def update(self, t: dict, now: float) -> bool:
        """テレメトリ1件を反映する。積算したら True。"""
        last = self._last
        self._last = {"ms": t.get("ms"), "now": now, "yaw_deg": t.get("yaw_deg"), "enc": t.get("enc")}
        if last is None:
            return False
        dt = None
        if t.get("ms") is not None and last.get("ms") is not None:
            dms = int(t["ms"]) - int(last["ms"])
            if 0 < dms < 1000:
                dt = dms / 1000.0
        if dt is None:
            dt = now - float(last["now"])
        if dt <= 0.0 or dt > 0.5:   # 間が空きすぎ（ESP32 の再起動など）は積算しない
            self.state.v = 0.0
            self.state.w = 0.0
            return False

        thr = float(t.get("thr", 0.0))
        steer = float(t.get("steer", 0.0))
        if abs(steer - self.last_steer) > 0.03 or abs(thr - self.last_thr) > 0.01:
            self.steady_since = now
        self.last_steer, self.last_thr = steer, thr
        target = self.speed.thr_to_speed(thr)
        tau = self.stop_tau if abs(target) < abs(self._v_model) else self.tau
        k = 1.0 if tau <= 0 else min(1.0, dt / tau)
        self._v_model += (target - self._v_model) * k
        if abs(self._v_model) < 1e-3:
            self._v_model = 0.0
        self.model_s += self._v_model * dt
        enc, enc0 = t.get("enc"), last.get("enc")
        if self.ticks_per_m > 0 and enc is not None and enc0 is not None and enc >= 0 and enc0 >= 0:
            v = (float(enc) - float(enc0)) / self.ticks_per_m / dt
            if thr < 0:
                v = -abs(v)
        else:
            v = self._v_model
            if self.speed_scale is not None and v != 0.0:
                v *= float(self.speed_scale(1 if v > 0 else -1))      # 走りながら学習した補正

        self.imu_ok = bool(t.get("imu_ok", True)) and t.get("yaw_deg") is not None
        if t.get("imu_ok", True) and t.get("yaw_deg") is not None and last.get("yaw_deg") is not None:
            dyaw = wrap_angle(math.radians(float(t["yaw_deg"]) - float(last["yaw_deg"])))
        else:
            dyaw = v * math.tan(steer * self.max_steer) / self.L * dt

        s = self.state
        mid = s.yaw + 0.5 * dyaw
        s.x += v * dt * math.cos(mid)
        s.y += v * dt * math.sin(mid)
        s.yaw = wrap_angle(s.yaw + dyaw)
        s.v = v
        s.w = dyaw / dt
        s.distance += abs(v) * dt
        return True
