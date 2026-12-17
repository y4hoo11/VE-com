"""marker_check で測った回を、ファイルに残す・読み直す・まとめる。ROS はいらない（numpy だけ）。

1 回ごとに JSON を 1 つ残す（marker_check.out_dir/<日付>/）。残しておけば、計算を直したときも走り直さずに出し直せる。
まとめ（robot.yaml・nav2_params.yaml に書くおすすめの値）は、ROS の無い PC でも出せる:

    cd edge_ai/ros2_ws/src/agv_vision
    python -m agv_vision.marker_report ../../marker_runs/20261218
"""
from __future__ import annotations

import json
import math
import statistics
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from .marker_fit import PoseSample, TurnResult, recommend, straight_speed, turn_result

STALL = "STALL"
STEER_ERR_MAX = 0.5      # 曲がる回の方向のずれ [度]。これより大きい回は、舵角のおすすめに使わない


def save_run(out_dir: str | Path, run: dict) -> Path:
    """1 回分を JSON に残す。run: kind（straight / turn）・throttle・steer・why・samples [[t, 前, 左]]・
    drive [[スロットル, ハンドル]]（ラズパイが実際に出した値）・output（ラズパイの robot_info の "drive"。
    ESP32 へ送った ‰ と ESC のパルス幅。2026-12-18 から）・cfg（測ったときの robot.yaml の値）など"""
    d = Path(out_dir)
    d.mkdir(parents=True, exist_ok=True)
    name = f"{time.strftime('%H%M%S')}_{run['kind']}_{float(run['steer'] if run['kind'] == 'turn' else run['throttle']):+.2f}"
    path = d / f"{name}.json"
    n = 1
    while path.exists():
        n += 1
        path = d / f"{name}_{n}.json"
    path.write_text(json.dumps(run, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


def load_runs(run_dir: str | Path) -> list[dict]:
    """残した回を、測った順に読む"""
    runs = []
    for p in sorted(Path(run_dir).glob("*.json")):
        try:
            r = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        r["_file"] = p.name
        runs.append(r)
    return runs


def actual(drive: list, thr: float, steer: float) -> tuple[float, float, str]:
    """ラズパイが実際に出したスロットル・ハンドル（届かなければ指令の値）と、気をつけること"""
    drive = [d for d in drive if abs(float(d[0])) > 0.0]
    if not drive:
        return thr, steer, "（ラズパイが出した値が届かないので、指令の値で計算）"
    thrs = [float(d[0]) for d in drive]
    note = ""
    if max(thrs) - min(thrs) > 0.005:
        note = "（走っている途中でスロットルが変わった。ラズパイを start_robot.sh measure で起動し直して測り直すと正確）"
    return statistics.median(thrs), statistics.median(float(d[1]) for d in drive), note


def output_text(output: list | None) -> str:
    """走っている間にラズパイが ESP32 へ送った ‰ と、ESC のパルス幅（robot_info の "drive"。2026-12-18 から）の 1 行。
    記録が無ければ ""（古い記録・ラズパイのコードが古い）"""
    rows = [o for o in (output or []) if isinstance(o, dict) and o.get("sentPm")]
    if not rows:
        return ""
    pms = [int(o["sentPm"]) for o in rows]
    pm = statistics.median_low(pms)
    esc = rows[pms.index(pm)].get("esc")
    s = f"ESP32 へ {pm:+d}‰"
    if min(pms) != max(pms):
        s += f"（途中で {min(pms):+d}〜{max(pms):+d}‰ に変わった）"
    if not esc:
        return s + "（ESP32 のパラメータが読めていなかったので、パルス幅は分からない）"
    clip = "・max_thr で切られた" if esc.get("clipped") else ""
    return s + f" → 約 {esc['us']} µs（車の{esc['dir']}・{esc['param']}{clip}）"


@dataclass
class RunResult:
    kind: str                       # straight / turn
    ok: bool                        # まとめに使える
    throttle: float                 # ラズパイが実際に出したスロットル
    steer: float                    # 〃 ハンドル
    speed: float | None = None      # まっすぐ: 本当の速さ [m/s]
    turn: TurnResult | None = None  # 曲がる: 当てはめた結果
    stalled: bool = False
    message: str = ""               # 人に見せる 1〜2 行


def analyze(run: dict) -> RunResult:
    """1 回分の記録から、本当の速さ・曲がり方を出す。ESP32 へ送った ‰ とパルス幅の記録があれば、それも見せる"""
    r = _analyze(run)
    out = output_text(run.get("output"))
    if out:
        r.message += f"\n    出力: {out}"
    return r


def _analyze(run: dict) -> RunResult:
    cfg = run["cfg"]
    sm, veh = cfg["speed_model"], cfg["vehicle"]
    kind, why = run["kind"], str(run.get("why", ""))
    samples = [PoseSample(*s) for s in run.get("samples", [])]
    thr, steer, note = actual(run.get("drive", []), float(run["throttle"]), float(run["steer"]))
    gain, db = float(sm["gain_mps"]), float(sm["deadband"])
    accel_s = float(cfg["accel_s"])
    if why == STALL:
        return RunResult(kind, False, thr, steer, stalled=True,
                         message=f"スロットル {thr:.3f} で動かなかったので止めた。モーターが焼けないよう、このスロットルは使わない")
    if kind == "straight":
        v = straight_speed(samples, skip_s=accel_s)
        if v is None:
            return RunResult(kind, False, thr, steer, message=f"測れなかった（{why}。走れた時間が短い）。もっと遠くから、もう一度")
        return RunResult(kind, True, thr, steer, speed=v,
                         message=f"本当の速さ {v:.3f} m/s（スロットル {thr:.3f}。今の換算では {gain * (thr - db):.3f} m/s。{why}）{note}")

    L = float(veh["wheelbase"])
    kappa0 = math.tan(steer * math.radians(float(veh["max_steer_deg"]))) / L
    r = turn_result(samples, L, steer, cam=tuple(cfg["camera_xy"]), kappa0=kappa0, skip_s=accel_s)
    if r is None:
        return RunResult(kind, False, thr, steer,
                         message=f"測れなかった（{why}。向きが 10° も変わらなかった）。マーカーが画面の端に映るように置いて、もう一度")
    if not r.direction_ok:
        return RunResult(kind, False, thr, steer, turn=r, message="ハンドルと逆に曲がった。ESP32 のハンドルの向き（steer_invert）を確かめる")
    msg = (f"半径 {r.radius:.2f}m・本当の舵角 {r.steer_deg:.1f}°（いっぱいなら {r.max_steer_deg:.1f}°）・"
           f"回る速さ {math.degrees(abs(r.yaw_rate)):.0f}°/秒・速さ {r.speed:.2f} m/s"
           f"（向きが {abs(r.sweep_deg):.0f}° 変わる間を測った。方向のずれ {r.bearing_err_deg:.2f}°。{why}）{note}")
    if r.bearing_err_deg > STEER_ERR_MAX:
        msg += f"\n    ※ 方向のずれが {STEER_ERR_MAX}° より大きい（滑った・マーカーを見まちがえた など）。測り直すと正確"
    return RunResult(kind, True, thr, steer, turn=r, message=msg)


def report_lines(cfg: dict, results: list[RunResult], vbats: list[float] | None = None) -> list[str]:
    """測れた回をまとめて、robot.yaml・nav2_params.yaml に書くおすすめの値を出す"""
    from agv_main.speed_fit import fit_speed_model   # agv_main も ROS がいらない

    sm, veh, mc = cfg["speed_model"], cfg["vehicle"], cfg
    old_gain, old_db = float(sm["gain_mps"]), float(sm["deadband"])
    old_steer, L = float(veh["max_steer_deg"]), float(veh["wheelbase"])
    floor_thr = float(sm["min_throttle"])
    straight = [(r.throttle, r.speed) for r in results if r.ok and r.kind == "straight"]
    turns = [r for r in results if r.ok and r.kind == "turn"]
    out: list[str] = []
    for r in results:
        if r.stalled:
            out.append(f"※ {r.kind} の回で、スロットル {r.throttle:.3f} では動かなかった。min_throttle を上げるか相談する")
    if not straight and not turns:
        return out + ["測れた回が無いので、おすすめの値は出せない"]
    out.append("=== 結果 ===")
    if vbats:
        out.append(f"  電池 {min(vbats):.2f}〜{max(vbats):.2f} V で測った（電池が減ると遅くなる）")
    for thr, v in straight:
        out.append(f"  まっすぐ  スロットル {thr:.3f} → 本当の速さ {v:.3f} m/s（今の換算 {old_gain * (thr - old_db):.3f} m/s）")
    for r in turns:
        w_now = old_gain * (r.throttle - old_db) * math.tan(r.steer * math.radians(old_steer)) / L
        out.append(f"  曲がる    ハンドル {r.steer:+.2f}・スロットル {r.throttle:.3f} → 回る速さ "
                   f"{math.degrees(abs(r.turn.yaw_rate)):.0f}°/秒（今の換算 {math.degrees(abs(w_now)):.0f}°/秒）・"
                   f"本当の舵角 {r.turn.steer_deg:.1f}°（方向のずれ {r.turn.bearing_err_deg:.2f}°）")

    gain, db = old_gain, old_db
    if straight:
        fit = fit_speed_model(straight, old_db)
        if fit:
            gain, db = fit
        else:
            out.append("速さの換算を出せなかった（速さがほとんど 0 など）。車が動いているか確かめる")
    steer_deg = None
    good = [r for r in turns if r.turn.bearing_err_deg <= STEER_ERR_MAX]
    pick = [r for r in good if abs(r.steer) >= 0.9] or good
    if pick:
        steer_deg = sum(r.turn.max_steer_deg for r in pick) / len(pick)
        if len(pick) >= 2:
            spread = max(r.turn.max_steer_deg for r in pick) - min(r.turn.max_steer_deg for r in pick)
            out.append(f"  いっぱいの舵角は {len(pick)} 回の平均（左右・回ごとの差 {spread:.1f}°）")
    elif turns:
        out.append(f"曲がる回は、どれも方向のずれが {STEER_ERR_MAX}° より大きかった（滑った・マーカーを見まちがえた など）。"
                   "舵角のおすすめは出さない。測り直す")

    rec = recommend(gain, db, steer_deg, min_throttle=floor_thr, wheelbase=L,
                    old_gain=old_gain, old_deadband=old_db, cruise_now=float(mc["nav2_desired_linear_vel"]),
                    approach_now=float(mc["nav2_min_approach_linear_velocity"]),
                    scaling_min_now=float(mc["nav2_regulated_linear_scaling_min_speed"]))
    if straight and not rec.floor_moves:
        out.append(f"※ 測った deadband {rec.deadband:.3f} が、いちばん弱いスロットル {floor_thr} 以上。"
                   "このスロットルではモーターが回らずに焼けるおそれがある。min_throttle を上げるか相談する"
                   "（min_speed・Nav2 のいちばん遅い速さのおすすめは出さない）")
    out.append("")
    out.append("robot.yaml（agv_main/config）に書く値（おすすめ）:")
    if straight:
        out.append(f"    speed_model.deadband: {rec.deadband:.3f}")
        out.append(f"    speed_model.gain_mps: {rec.gain_mps:.2f}")
        if rec.floor_moves:
            out.append(f"    speed_model.min_speed: {rec.min_speed:.2f}      # いちばん弱いスロットル {floor_thr} で出る速さ")
        if len({round(t, 3) for t, _ in straight}) == 1:
            out.append("    ※ 1 つのスロットルだけで測ったので、deadband は今のまま。2 つ以上で測るともっと正確")
    if steer_deg is not None:
        out.append(f"    vehicle.max_steer_deg: {steer_deg:.1f}")
    out.append("  シミュレーターは robot.yaml の値で走る（sim.true_* が 0 のとき）ので、書けば実機と同じ速さ・曲がり方になる")
    out.append("")
    out.append("nav2_params.yaml（agv_navigation/config）に書く値（おすすめ）:")
    if straight:
        if rec.floor_moves:
            out.append(f"    min_approach_linear_velocity: {rec.nav2_min_approach:.2f}")
            out.append(f"    regulated_linear_scaling_min_speed: {rec.nav2_scaling_min:.2f}")
        out.append(f"    desired_linear_vel: {rec.cruise_speed:.2f}   # 今の巡航（{float(mc['nav2_desired_linear_vel'])} m/s の指令）と"
                   "同じ強さで、実機が本当に出している速さ")
        out.append("      ※ velocity_smoother の max_velocity の 1 つ目は desired_linear_vel 以上にする")
        if rec.cruise_speed > 0.50:
            out.append("      ※ Web の設定「最高速度」は 0.50 m/s までなので、届くと巡航は 0.50 m/s に下がる（driving_limits.py）")
    if rec.turning_radius is not None:
        out.append(f"    minimum_turning_radius: {rec.turning_radius:.2f}   # = ホイールベース / tan(舵角) + 余裕 0.05m")
    return out


def report_dir(run_dir: str | Path) -> list[str]:
    """フォルダに残した回を全部読んで、1 回ずつの結果とまとめを出す。cfg は最後の回のもの"""
    runs = load_runs(run_dir)
    if not runs:
        return [f"{run_dir} に測った回がない"]
    out, results, vbats = [], [], []
    for run in runs:
        r = analyze(run)
        results.append(r)
        if run.get("vbat"):
            vbats.append(float(run["vbat"]))
        label = "まっすぐ" if r.kind == "straight" else f"曲がる（ハンドル {float(run['steer']):+.2f}）"
        out.append(f"{run['_file']}  {label}: {r.message}")
    gains = {(run["cfg"]["speed_model"]["gain_mps"], run["cfg"]["speed_model"]["deadband"],
              run["cfg"]["vehicle"]["max_steer_deg"]) for run in runs}
    if len(gains) > 1:
        out.append("※ 途中で robot.yaml の値が変わっている。「今の換算」は最後の回の値で出す（本当の速さ・舵角は変わらない）")
    return out + [""] + report_lines(runs[-1]["cfg"], results, vbats)


def main(argv=None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args:
        print(__doc__)
        return 1
    print("\n".join(report_dir(args[0])))
    return 0


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agv_main"))
    raise SystemExit(main())
