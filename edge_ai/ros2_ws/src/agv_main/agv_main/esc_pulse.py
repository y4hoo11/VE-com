"""ESP32 に送るスロットル（‰）が、ESC へのパルス幅（µs）にいくつになるかを計算する（2026-12-18 から）。

ESP32 のファームウェアと同じ計算をラズパイ側でもする。実機が無くても、送った値で何が出るかが分かるように。
写しているのは esp32_firmware/src/drive.cpp の次の 3 か所（変えたら、こちらとテストも合わせる）:

  - Drive::update の最初:   target = constrain(thr, -max_thr, max_thr)。esc_mode 2（後退なし）なら後退は 0
  - Drive::thrToUs:          thr_invert で向きを反転 → 向きに合う幅（esc_fwd_us / esc_rev_us）で
                             neutral ± (deadband + |thr| × (幅 − deadband) / 1000)（C の整数の割り算 = 0 に向けて切り捨て）
  - Drive::write:            900〜2100 µs に収める

気をつけること: 実機は thr_invert = 1。そのため「車の前進」は esc_rev_us（1500 より小さいパルス）、
「車の後退」は esc_fwd_us（1500 より大きいパルス）で決まる。名前と逆なので、まちがえやすい。

ここでは「止まらずに同じスロットルを出し続けたとき」のパルスを出す。次のものは入れていない:
  加速の制限（thr_slew。0 から上げるとき少しだけかかる）・後退の 2 度押し（ブレーキ → ニュートラル → 後退）・
  止まるときのブレーキ・超音波の停止・非常停止
"""
from __future__ import annotations

from dataclasses import dataclass

# esp32_firmware/src/params.h の初期値（ESP32 から読めなかったものに使う）
DEFAULTS = {
    "esc_neutral_us": 1500, "esc_fwd_us": 500, "esc_rev_us": 500, "esc_deadband_us": 40,
    "thr_invert": 0, "esc_mode": 0, "max_thr": 600, "brake_ms": 150, "rev_arm_ms": 150,
}
US_MIN, US_MAX = 900, 2100   # Drive::write の constrain
# これがそろえば計算できる（$R の返事は params.h の順。max_thr はこれらより後に来る）
REQUIRED = ("esc_neutral_us", "esc_fwd_us", "esc_rev_us", "esc_deadband_us", "thr_invert", "max_thr")


def _cdiv(a: int, b: int) -> int:
    """C の整数の割り算（0 に向けて切り捨て）。Python の // は負の数で切り捨ての向きが違う"""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b > 0) else -q


def parse_params(raw: dict | None) -> dict | None:
    """ESP32 から読んだパラメータ（$p の値。文字列のことがある）を int にする。
    パルスの計算に要るものがそろっていなければ None（まだ読めていない・読んでいる途中）。
    そろっていないもの（brake_ms など）は params.h の初期値"""
    raw = raw or {}
    if not all(k in raw for k in REQUIRED):
        return None
    out = dict(DEFAULTS)
    for k in DEFAULTS:
        try:
            if k in raw:
                out[k] = int(raw[k])
        except (TypeError, ValueError):
            pass
    return out


def clamp_thr(thr_pm: int, p: dict) -> int:
    """Drive::update の最初と同じ: max_thr で切る。esc_mode 2 なら後退は 0"""
    m = int(p["max_thr"])
    t = max(-m, min(m, int(thr_pm)))
    if int(p["esc_mode"]) == 2 and t < 0:
        t = 0
    return t


def thr_to_us(thr_pm: int, p: dict) -> int:
    """Drive::thrToUs と同じ（max_thr で切ったあとの ‰ を渡す）。Drive::write の 900〜2100 µs も入れる"""
    thr_pm = int(thr_pm)
    if thr_pm == 0:
        us = int(p["esc_neutral_us"])
    else:
        t = -thr_pm if int(p["thr_invert"]) else thr_pm
        rng = int(p["esc_fwd_us"]) if t > 0 else int(p["esc_rev_us"])
        db = int(p["esc_deadband_us"])
        mag = db + _cdiv(abs(t) * (rng - db), 1000)
        us = int(p["esc_neutral_us"]) + (mag if t > 0 else -mag)
    return max(US_MIN, min(US_MAX, us))


def range_param(thr_pm: int, p: dict) -> str:
    """そのスロットルのパルスを決める ESP32 のパラメータの名前（esc_fwd_us / esc_rev_us）。0 なら esc_neutral_us"""
    if thr_pm == 0:
        return "esc_neutral_us"
    t = -thr_pm if int(p["thr_invert"]) else thr_pm
    return "esc_fwd_us" if t > 0 else "esc_rev_us"


@dataclass
class EscOutput:
    sent_pm: int        # ESP32 へ送った ‰（+ が車の前進）
    pm: int             # max_thr・esc_mode で切ったあとの ‰（ESP32 が実際に使う）
    us: int             # パルス幅 [µs]
    direction: str      # 前進 / 後退 / 止まる
    param: str          # パルスを決める ESP32 のパラメータ
    clipped: bool       # max_thr（または esc_mode 2）で弱くされた
    inverted: bool      # thr_invert = 1（パラメータの名前と車の向きが逆）

    def param_text(self) -> str:
        """例: esc_rev_us（thr_invert 1 のため、車の前進はこちら）"""
        if self.param == "esc_neutral_us" or not self.inverted:
            return self.param
        return f"{self.param}（thr_invert 1 のため、車の{self.direction}はこちら）"

    def to_dict(self) -> dict:
        return {"pm": self.pm, "us": self.us, "dir": self.direction, "param": self.param, "clipped": self.clipped}


def explain(thr_pm: int, p: dict) -> EscOutput:
    """送るスロットル thr_pm（‰）で、ESP32 が出し続けるパルスと、それを決めるパラメータ"""
    thr_pm = int(thr_pm)
    pm = clamp_thr(thr_pm, p)
    direction = "前進" if pm > 0 else "後退" if pm < 0 else "止まる"
    return EscOutput(thr_pm, pm, thr_to_us(pm, p), direction, range_param(pm, p), pm != thr_pm,
                     bool(int(p["thr_invert"])))


def brake_us(p: dict) -> int:
    """後退の 2 度押しの 1 回目（ブレーキ）のパルス（Drive::update の BRAKE: −max(min(500, max_thr), |thr|)）。
    弱いスロットルなら min(500, max_thr) の強さになる"""
    return thr_to_us(-min(500, int(p["max_thr"])), p)
