"""marker_check が、ラズパイの安全ガードと同じ式で「どこで止めるか」を決める計算（2026-12-18 から）。ROS はいらない。

測るときも、安全ガードはいつも通り効く（運行と同じ決まりで測る）。ガードが途中で減速させると、その回の速さは
「決まったスロットルの速さ」ではなくなる。そこで marker_check は、ガードが減速を始める距離を同じ式
（agv_main.safety.guard_distances）で出し、その少し手前で自分から止める。値はラズパイが agv/safety に載せる
今の値（Web の設定で stop_distance が変わっていれば、その値）を使い、届かなければ robot.yaml の値を使う。

距離の基準のちがい:
  - マーカーまでの距離（marker_check）: カメラから壁のマーカーまで。車の向きに沿った前への距離 front.x
  - 安全ガードの距離: 車の前端から、進む先の物（ここでは壁）まで。前端 = 車体の中心から前へ 全長の半分（vehicle.length / 2）
  - カメラは車体の中心から前へ camera_mount.x にある。壁が車の向きに直角なら
        前端から壁まで = front.x + camera_mount.x − vehicle.length / 2
    今の robot.yaml（camera_mount.x 0.215・length 0.45）では、前端から壁まで = マーカーまで − 0.01m
  - 車が壁に斜めに向いていると、前端の角のほうが壁に近い。marker_check は向きのずれ 15° 以内でしか走らないので、
    ずれは小さい（車幅の半分 0.1m × tan 15° ≈ 0.03m）。この分は margin（余裕）に入れてある
"""
from __future__ import annotations

import math
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from .marker_fit import PoseSample

try:
    from agv_main.safety import guard_distances
except ImportError:      # ROS の無い PC で python -m agv_vision.marker_report として動かしたとき（agv_main は numpy だけで動く）
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agv_main"))
    from agv_main.safety import guard_distances

# robot.yaml（agv_main/config）の safety・vehicle.length・autocal の値。記録に無い古い回と、yaml が読めないときに使う
GUARD_DEFAULTS = {"stop_distance": 0.45, "slow_distance": 1.2, "speed_gain": 0.8, "curve_scale": 0.6,
                  "approach_latency_s": 0.25, "brake_decel": 1.5, "approach_window_s": 0.5, "half_length": 0.225}
AUTOCAL_DEFAULTS = {"scale_min": 0.3, "scale_max": 4.0}
LIDAR_DELAY_S = 0.13      # LiDAR の 1 回転ぶんの遅れ [s]（robot.yaml の approach_latency_s の説明と同じ）


def guard_uses_approach(p: dict) -> bool:
    """安全ガードが近づく速さを使うか（approach_window_s が 0 以下なら使わない。SafetyGuard.approach_speed が 0 を返す）"""
    return float(p.get("approach_window_s", GUARD_DEFAULTS["approach_window_s"])) > 0.0


def guard_straight(p: dict, throttle: float, speed: float) -> tuple[float, float, float]:
    """まっすぐ近づくときの、安全ガードの (止まる距離, 減速を始める距離, k_curve)。本物のガードと同じく、
    approach_window_s が 0 以下なら近づく速さは足さない（2026-12-18 から）"""
    return guard_distances(p, throttle, 0.0, speed if guard_uses_approach(p) else 0.0)


GUARD_LATE_S = 0.3   # 止める指令のあと、この秒数までに届いた安全ガードの状態も「止める前」とみなす（届くまでの遅れの分）


def guard_hit_before(safety_log: list, stop_sent: float | None, late_s: float = GUARD_LATE_S) -> tuple[bool, str]:
    """止める指令より前に、安全ガードが減速・停止させたか。(させた, どう見たか)。
    safety_log: [この PC で受け取った時刻, 状態, ...]。agv/safety は通信の遅れの分だけ遅れて届くので、
    止める指令の late_s 秒後までに受け取った状態も入れる（止める指令が届いたあとは、ガードは CLEAR を返すので、
    この間の SLOW・HOLD は止める前のもの）"""
    if stop_sent is None:
        drove, how = safety_log, "走っている間に受け取った安全ガードの状態"
    else:
        drove = [e for e in safety_log if float(e[0]) <= float(stop_sent) + late_s]
        how = f"止める指令の {late_s} 秒後までに受け取った安全ガードの状態（届くまでの遅れの分）"
    return any(e[1] not in ("CLEAR", "NO_COMMAND", "") for e in drove), how


def guard_params(safety: dict | None = None, length: float | None = None, live: dict | None = None) -> dict:
    """距離の計算に使う値。live（ラズパイが agv/safety に載せた今の値）があればそれ、無ければ robot.yaml の safety"""
    p = dict(GUARD_DEFAULTS)
    for k in GUARD_DEFAULTS:
        if safety and k in safety:
            p[k] = float(safety[k])
    if length:
        p["half_length"] = float(length) / 2.0
    for k in GUARD_DEFAULTS:
        if live and k in live:
            p[k] = float(live[k])
    return p


def robot_yaml_values() -> tuple[dict, dict, str]:
    """記録に安全ガードの値が無い古い回のために、今の robot.yaml を読む。(guard の値, autocal の値, どこから)"""
    path = Path(__file__).resolve().parents[2] / "agv_main" / "config" / "robot.yaml"
    try:
        import yaml
        root = yaml.safe_load(path.read_text(encoding="utf-8"))["/**"]["ros__parameters"]
        ac = root.get("autocal", {})
        return (guard_params(root.get("safety"), root.get("vehicle", {}).get("length")),
                {k: float(ac.get(k, v)) for k, v in AUTOCAL_DEFAULTS.items()}, "今の robot.yaml の値")
    except Exception:   # yaml が無い・ファイルが無い（インストールした先で動かしたとき）
        return dict(GUARD_DEFAULTS), dict(AUTOCAL_DEFAULTS), "robot.yaml（2026-12-18）の値"


def front_gap(marker_x: float, cam_x: float, half_length: float) -> float:
    """カメラからマーカーまでの前への距離 → 車の前端から壁まで [m]（安全ガードの距離の基準）"""
    return marker_x + cam_x - half_length


def marker_x_at(gap: float, cam_x: float, half_length: float) -> float:
    """前端から壁まで gap [m] のときの、カメラからマーカーまでの距離"""
    return gap - cam_x + half_length


def approach_speed(samples: list[PoseSample], window_s: float) -> float:
    """マーカーで測った、壁に近づく速さ [m/s]（最後の window_s 秒の前への距離の縮み方。安全ガードの LiDAR と同じ見方）。
    1 枚ずつ数 cm ぶれるので、両端の差ではなく直線を当てはめる。記録が足りなければ 0"""
    if len(samples) < 2:
        return 0.0
    use = [s for s in samples if s.t >= samples[-1].t - max(0.2, window_s)]
    if len(use) < 2 or use[-1].t - use[0].t < 0.15:
        return 0.0
    n = len(use)
    mt = sum(s.t for s in use) / n
    mx = sum(s.x for s in use) / n
    den = sum((s.t - mt) ** 2 for s in use)
    slope = sum((s.t - mt) * (s.x - mx) for s in use) / den if den > 0 else 0.0
    return max(0.0, -slope)


def image_lag(samples: list[PoseSample], recv: list[float], now: float) -> float:
    """最後の画像が撮られてから今までに、ふだんより余計にたった秒数（2026-12-18 から）。
    画像の時刻はラズパイの時計なので、「受け取った時刻 − 撮った時刻」のいちばん小さいものを時計のずれとみなして引く
    （marker_report.stop_on_camera_clock と同じ見方）。Wi-Fi で画像がたまると、ここが伸びる"""
    if not samples or len(recv) < len(samples):
        return 0.0
    offset = min(float(r) - s.t for s, r in zip(samples, recv))
    return max(0.0, now - samples[-1].t - offset)


@dataclass
class StopPlan:
    speed: float          # 近づく速さ [m/s]
    throttle: float       # ラズパイが出すスロットル（安全ガードはこれで speed_gain の分を足す）
    stop_d: float         # 安全ガードが止める距離（前端から壁まで）[m]
    slow_d: float         # 安全ガードが減速を始める距離（前端から壁まで）[m]
    stop_gap: float       # marker_check が止める所（前端から壁まで）[m]
    stop_x: float         # 〃（カメラからマーカーまで）[m]

    def text(self) -> str:
        return (f"近づく速さ {self.speed:.2f} m/s・スロットル {self.throttle:.3f} で、安全ガードが減速を始めるのは前端から "
                f"{self.slow_d:.2f}m（止まるのは {self.stop_d:.2f}m）")


def plan_stop(p: dict, throttle: float, speed: float, cam_x: float, margin: float, lookahead_s: float,
              floor_x: float = 0.0) -> StopPlan:
    """安全ガードが減速を始める前に止める所。減速を始める距離 + margin + 速さ × lookahead_s
    （画像は 0.2 秒ごとにしか来ない・止める指令が届くまでの遅れの間に進む分）。floor_x より近くにはしない"""
    stop_d, slow_d, _ = guard_straight(p, throttle, speed)
    gap = slow_d + margin + speed * lookahead_s
    x = max(floor_x, marker_x_at(gap, cam_x, p["half_length"]))
    return StopPlan(speed, throttle, stop_d, slow_d, front_gap(x, cam_x, p["half_length"]), x)


def brake_room_x(p: dict, speed: float, cam_x: float, min_decel: float, max_latency: float) -> float:
    """ブレーキの回: ブレーキが思ったより効かなくても（減速 min_decel・遅れ max_latency）、止まったときに
    前端から壁まで stop_distance が残る、止める指令の所（カメラからマーカーまで）"""
    need = float(p["stop_distance"]) + speed * max_latency + speed * speed / (2.0 * max(0.1, min_decel))
    return marker_x_at(need, cam_x, p["half_length"])


FRAME_S = 0.2     # カメラの画像の間（5 枚/秒）[s]


def start_needed(stop_x: float, speed: float, accel_s: float, measure_s: float) -> float:
    """止める所までに、加速（accel_s 秒）と測る間（measure_s 秒）を走れる、走り出す所（カメラからマーカーまで）[m]。
    加速中はだいたい一定の割合で速くなるので、加速の間に進むのは 速さ × accel_s の半分とみる
    （2026-12-17 の実機: 0.7 秒で約 0.3m・そのあと約 1 m/s）。画像は 0.2 秒ごとなので、その 1 枚ぶんも足す"""
    return stop_x + speed * (accel_s * 0.5 + measure_s + FRAME_S)


UNKNOWN_SPEED = "今の換算（実機の速さは、まだ 1 回も測っていない）"


SAME_THR = 0.003     # 実際に出したスロットルの差がこれ以内なら「同じスロットル」の記録とみなす


def expected_speed(model_speed: float, throttle: float, measured: list[tuple[float, float]], day: str = "",
                   model_at: Callable[[float], float] | None = None) -> tuple[float, str]:
    """走る前に見積もる速さ。(速さ, どこから)。measured はいちばん新しい日の (実際に出したスロットル, 速さ)
    （marker_report.speed_evidence。測れなかった回の近づく速さも入る）。model_at はスロットル → 換算の速さ。
    どの場合も、見積もりは遅すぎない側（走り出しが遠めになる側）に寄せる:
    - 同じスロットル（± SAME_THR）の記録があれば、そのいちばん速い値
    - もっと強いスロットルの記録があれば、その中でいちばん遅い値（本当の速さはこれより遅いはず）
    - もっと弱いスロットルの記録しか無ければ、「本当の速さ ÷ 換算」のいちばん大きい比 × このスロットルの換算の速さ
      （強いほうへ延ばした見積もり。弱いスロットルの速さそのままでは、遅すぎる側になる）
    - 何も無ければ換算の速さ。UNKNOWN_SPEED を返すので、look が「近すぎるかもしれない」と出す
    換算のほうが速ければ換算を使う"""
    when = f"{day} の" if day else ""
    same = [v for t, v in measured if abs(t - throttle) <= SAME_THR]
    if same:
        return max(model_speed, max(same)), f"{when}実機の記録（同じスロットル）"
    stronger = [v for t, v in measured if t > throttle + SAME_THR]
    if stronger:
        return max(model_speed, min(stronger)), f"{when}もっと強いスロットルの記録（本当の速さはこれより遅いはず）"
    weaker = [(t, v) for t, v in measured if t < throttle - SAME_THR]
    if weaker:
        ratios = [v / model_at(t) for t, v in weaker if model_at is not None and model_at(t) > 0.0]
        est = max(ratios) * model_speed if ratios and model_speed > 0.0 else 0.0
        est = max(est, max(v for _, v in weaker))
        return max(model_speed, est), f"{when}もっと弱いスロットルの記録から、換算との比で強いほうへ延ばした見積もり"
    return model_speed, UNKNOWN_SPEED


def intervention_text(run: dict, p: dict, cam_x: float, source: str) -> str:
    """安全ガードが途中で減速・停止させた回の説明。その回のデータはそのまま残して使い、なぜそうなったかを数字で見せる"""
    samples = [PoseSample(*s) for s in run.get("samples", [])]
    g = run.get("guard") or {}
    pi = [e for e in g.get("safety_log", []) if e[1] not in ("CLEAR", "NO_COMMAND", "")]
    recv = run.get("recv") or []
    # ガードが変わった時刻（無ければ止める指令の時刻）より前に受け取った画像だけを見る（この PC の時計どうしで比べる）
    until = pi[0][0] if pi else run.get("stop_sent")
    if until is not None and len(recv) == len(samples):
        samples = [s for s, r in zip(samples, recv) if r <= float(until)] or samples[:1]
    if not samples:
        return ""
    last = samples[-1]
    appr = approach_speed(samples, float(p["approach_window_s"]))
    thr = max([float(d[0]) for d in run.get("drive", []) if abs(float(d[0])) > 0] or [float(run["throttle"])])
    stop_d, slow_d, _ = guard_straight(p, thr, appr)
    gap = front_gap(last.x, cam_x, p["half_length"])
    # 画像は 0.2 秒ごとなので、ガードが変わったのは最後の画像から次の画像までのあいだ
    dt = (samples[-1].t - samples[0].t) / (len(samples) - 1) if len(samples) > 1 else 0.2
    near = gap - appr * dt
    s = (f"最後の画像で、マーカーで測った前端から壁まで {gap:.2f}m・近づく速さ {appr:.2f} m/s"
         f"（次の画像までに {appr * dt:.2f}m 進むので、ガードが変わったのは前端から約 {near:.2f}〜{gap:.2f}m）。"
         f"同じ式では、安全ガードが減速を始めるのは {slow_d:.2f}m・止まるのは {stop_d:.2f}m（スロットル {thr:.3f}・{source}）")
    if slow_d < near - 0.05:
        s += "。マーカーの値では、まだ減速の手前。LiDAR の距離か近づく速さが、マーカーとずれている"
    elif slow_d > gap:
        s += "。マーカーの値でも、もう減速の区間に入っていた（止める所が近すぎた）"
    else:
        s += "。マーカーの値と同じ式の値は合っている（止める所が近すぎた）"
    if pi:
        e = pi[0]
        s += f"。ラズパイの言い分: {e[1]}「{e[2]}」"
        if len(e) > 4 and e[4]:
            s += f"（LiDAR の近づく速さ {float(e[4]):.2f} m/s）"
    if g.get("stop_x") is not None:
        s += f"。marker_check はマーカーまで {float(g['stop_x']):.2f}m で止めるつもりだった"
    elif not g:
        s += "。この回は、止める所を安全ガードの式で決める前（マーカーまで 1.7m で止めていた）"
    return s


def run_plan(p: dict, kind: str, throttle: float, speed: float, cam_x: float, mc: dict) -> tuple[float, float, StopPlan]:
    """まっすぐ・ブレーキの回の (止める所, 走り出しに要る所, 計算の中身)。どちらもカメラからマーカーまで [m]。
    ブレーキの回は、ブレーキが思ったより効かなくても壁まで stop_distance が残る所より手前で止める"""
    plan = plan_stop(p, throttle, speed, cam_x, float(mc["guard_margin"]), float(mc["guard_lookahead_s"]),
                     float(mc["stop_min"]))
    x = plan.stop_x
    if kind == "brake":
        x = max(x, brake_room_x(p, speed, cam_x, float(mc["brake_min_decel"]), float(mc["brake_max_latency_s"])))
    need = max(float(mc["min_start"]), start_needed(x, speed, float(mc["accel_s"]), float(mc["measure_s"])))
    return x, need, plan


def plan_text(x: float, need: float, plan: StopPlan, speed_src: str) -> str:
    """look で見せる 1 行: どこで止めて、どこから走り出せばよいか"""
    return (f"{plan.text()}（速さは{speed_src}）→ マーカーまで {x:.2f}m で止める。走り出しはマーカーまで {need:.2f}m 以上")


MARKER_BOTTOM = 0.05     # マーカーの下辺の床からの高さ [m]（marker_z = これ + 一辺の半分）


def bigger_marker(need: float, max_distance: float, marker_size: float) -> tuple[float, float, float]:
    """need [m] から測れる、大きいマーカー。(一辺 [m]・使える距離 [m]・中心の高さ [m])。
    同じ画素の大きさに映る距離は一辺に比例するので、使える距離も一辺に比例して延びる（25cm で 3.5m → 50cm で約 7m）。
    一辺は 5cm きざみで切り上げる"""
    size = up(marker_size * need / max(1e-6, max_distance), 0.05)
    return size, max_distance * size / marker_size, MARKER_BOTTOM + size / 2.0


def start_problem(marker_x: float, x: float, need: float, plan: StopPlan, speed_src: str, max_distance: float,
                  mc: dict, marker_size: float = 0.25) -> str | None:
    """まっすぐ・ブレーキの回を、今の所から走り出せない理由（無ければ None）。
    走り出しに要る距離が、マーカーが使える距離より遠いときは走らせない（測る間・余裕を削って詰め込まない）。
    そのときは、どの値をどう変えればよいかまで出す"""
    if need > max_distance:
        size, dist, z = bigger_marker(need, max_distance, marker_size)
        return (f"走り出しに要る距離 {need:.2f}m が、マーカーが使える距離（marker_check.max_distance）{max_distance:.1f}m より遠いので"
                f"走らせない（{plan.text()}。速さは{speed_src}。マーカーまで {x:.2f}m で止めるには、そこまでに加速 "
                f"{float(mc['accel_s'])} 秒と測る {float(mc['measure_s'])} 秒を走る必要がある）。"
                f"大きいマーカーにすれば、使える距離は一辺に比例して延びる（一辺 {marker_size * 100:.0f}cm で "
                f"{max_distance:.1f}m → 一辺 {marker_size * 2 * 100:.0f}cm で約 {max_distance * 2:.0f}m）。"
                f"一辺 {size * 100:.0f}cm 以上のマーカーを下辺 {MARKER_BOTTOM * 100:.0f}cm で貼り、vision.yaml の marker_size: "
                f"{size:.2f}・marker_check.max_distance: {dist:.1f}・marker_check.marker_z: {z:.3f}（貼る高さを変えたら中心の高さ）"
                "に直す。マーカーは make_markers --size-mm で印刷する")
    if marker_x < need:
        return (f"マーカーまで {marker_x:.2f}m。{need:.2f}m 以上離す（マーカーまで {x:.2f}m で止めるため。{plan.text()}。"
                f"速さは{speed_src}）")
    return None


def up(x: float, step: float) -> float:
    return math.ceil(x / step - 1e-9) * step


def down(x: float, step: float) -> float:
    return math.floor(x / step + 1e-9) * step
