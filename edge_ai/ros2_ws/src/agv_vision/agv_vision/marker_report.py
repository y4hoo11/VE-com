"""marker_check で測った回を、ファイルに残す・読み直す・まとめる。ROS はいらない（numpy だけ）。

1 回ごとに JSON を 1 つ残す（marker_check.out_dir/<日付>/）。残しておけば、計算を直したときも走り直さずに出し直せる。
まとめ（robot.yaml・nav2_params.yaml に書くおすすめの値）は、ROS の無い PC でも出せる:

    cd edge_ai/ros2_ws/src/agv_vision
    python -m agv_vision.marker_report ../../marker_runs/20261218

まとめの最後に「測るときと運行のずれ」を出す（2026-12-18 から）: 測った速さ・ブレーキで、Nav2 の速さ・安全ガードの
止まる距離・走りながらの自動補正・/odom が、思っている通りに動くかを 1 行ずつ OK / 要確認 で見せる。
"""
from __future__ import annotations

import json
import math
import statistics
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from .marker_fit import BrakeResult, PoseSample, Recommendation, TurnResult, brake_fit, recommend, straight_speed, turn_result
from .marker_guard import (AUTOCAL_DEFAULTS, LIDAR_DELAY_S, down, guard_params, guard_straight, guard_uses_approach,
                           approach_speed, intervention_text, robot_yaml_values, up)

STALL = "STALL"
STEER_ERR_MAX = 0.5      # 曲がる回の方向のずれ [度]。これより大きい回は、舵角のおすすめに使わない


def save_run(out_dir: str | Path, run: dict) -> Path:
    """1 回分を JSON に残す。run: kind（straight / turn / brake）・throttle・steer・why・samples [[t, 前, 左]]・
    drive [[スロットル, ハンドル]]（ラズパイが実際に出した値）・output（ラズパイの robot_info の "drive"。
    ESP32 へ送った ‰ と ESC のパルス幅。2026-12-18 から）・cfg（測ったときの robot.yaml の値）など。
    2026-12-18 から: recv（画像ごとの、この PC で受け取った時刻）・guard（止める所の計算と、安全ガードの状態の移り変わり）・
    ブレーキの回は stop_sent（止める指令を送った、この PC の時刻）。obs [[t, 前, 左, 番号]]（写ったマーカー全部）・
    offsets（番号 → 基準のマーカーから壁に沿って左へ [m]）。samples は基準のマーカーだけ"""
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


def steady_approach(run: dict) -> float:
    """測れなかった回の速さの目安 [m/s]: 走り出しの加速（accel_s）より後の、マーカーで見た近づく速さの中央値。
    窓の長さはその回の安全ガードの approach_window_s（0 なら 0.5 秒）。1 枚や 2 枚の見まちがいでは動かないよう、
    いちばん大きい値ではなく中央値にする。画像の記録が足りなければ、止める所の計算の記録（guard.plan）の中央値"""
    cfg = run.get("cfg") or {}
    accel = float(cfg.get("accel_s", 0.7))
    window = float(run_guard(cfg)[0]["approach_window_s"]) if cfg.get("speed_model") else 0.5
    window = window if window > 0.0 else 0.5
    samples = [PoseSample(*s) for s in run.get("samples", [])]
    vals = [approach_speed(samples[:i + 1], window) for i in range(len(samples))
            if samples and samples[i].t >= samples[0].t + accel]
    vals = [v for v in vals if v > 0.0]
    if not vals:
        plan = [e for e in (run.get("guard") or {}).get("plan", []) if len(e) > 2]
        vals = [float(e[2]) for e in plan if float(e[0]) >= float(plan[0][0]) + accel and float(e[2]) > 0.0]
    return statistics.median(vals) if vals else 0.0


def speed_evidence(base: str | Path) -> tuple[list[tuple[float, float]], str]:
    """走る前に速さを見積もるための、実機の記録（いちばん新しい日のもの。前の日でもよい）。
    ([(実際に出したスロットル, 速さ)], 日付)。1 回ごとに 1 つの頑丈な値にする:
      - 速さを測れた回: 区間ごとの、直線を当てはめた本当の速さ（加速の分は除いてある）
      - 測れなかった回（ガードが止めた・短すぎた）: 加速より後の、近づく速さの中央値（steady_approach）
    回どうしは expected_speed が「いちばん速い回」を取る（走り出しが遠めになる側）。
    1 日目の最初の 1 回でも、前の日の記録から見積もれる（2026-12-18 から）。何も無ければ ([], "")"""
    days = sorted((p for p in Path(base).glob("[0-9]" * 8) if p.is_dir()), reverse=True)
    for d in days:
        ev: list[tuple[float, float]] = []
        for run in load_runs(d):
            if run.get("kind") not in ("straight", "brake"):
                continue
            try:
                r = analyze(run)
            except Exception:       # 古い形・壊れた記録は見積もりに使わない
                continue
            if r.points:
                ev += r.points
                continue
            thrs = [abs(float(x[0])) for x in run.get("drive", []) if abs(float(x[0])) > 0.0]
            v = steady_approach(run)
            if v > 0.05:
                ev.append((max(thrs) if thrs else float(run.get("throttle", 0.0)), v))
        if ev:
            return ev, f"{d.name[:4]}-{d.name[4:6]}-{d.name[6:]}"
    return [], ""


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


SETTLE_S = 0.5      # スロットルが途中で変わったあと、この秒数は速さが変わっている途中なので、速さの計算に使わない
THR_STEP = 0.002    # 実際に出したスロットルが、これより大きく変わったら別の区間にする


@dataclass
class Segment:
    """ラズパイが実際に出したスロットルが同じ間（安全ガードが途中で変えたら、そこで区切る）"""
    throttle: float          # 実際に出したスロットル
    t0: float                # 区間の最初と最後の画像の時刻（カメラの時計）
    t1: float
    frames: int
    speed: float | None      # 本当の速さ [m/s]。短すぎて出せなければ None
    first: bool              # 走り出しの区間（加速の分を飛ばす）

    def text(self) -> str:
        head = f"スロットル {self.throttle:.3f} の区間 {self.t1 - self.t0:.1f} 秒・{self.frames} 枚"
        if self.throttle <= 0.0:
            return f"{head}（止める指令・安全ガードの停止）→ 速さの換算には使わない"
        if self.speed is not None:
            return f"{head} → 本当の速さ {self.speed:.3f} m/s"
        skip = "走り出しの加速" if self.first else f"変わった直後の {SETTLE_S} 秒"
        return f"{head} → 短すぎて速さを出せない区間（{skip}を除くと 0.8 秒に足りない）"


def throttle_timeline(run: dict) -> list[tuple[float, float]] | None:
    """ラズパイが実際に出したスロットルの、時刻（この PC で受け取った時刻）つきの並び。
    agv/safety の throttle（出すスロットルが変わるとすぐ届く。減速中も LiDAR のたびに届く）と robot_info の drive.thrOut（1 秒に 1 回）から。
    記録が無い古い回は None。走り出す前の 0 は飛ばす"""
    ev = []
    for e in (run.get("guard") or {}).get("safety_log", []):
        if len(e) > 5 and e[5] is not None:
            ev.append((float(e[0]), abs(float(e[5]))))
    for o in run.get("output") or []:
        if isinstance(o, dict) and o.get("t") is not None and o.get("thrOut") is not None:
            ev.append((float(o["t"]), abs(float(o["thrOut"]))))
    ev.sort()
    while ev and ev[0][1] <= 0.0:
        ev.pop(0)
    return ev or None


def throttle_segments(run: dict, samples: list[PoseSample], accel_s: float) -> list[Segment] | None:
    """画像ごとに、そのとき実際に出していたスロットルを当て、スロットルが同じ間に区切って、区間ごとに速さを出す。
    安全ガードが途中でスロットルを変えた回も、捨てずに区間に分けて使う。記録が無ければ None"""
    ev = throttle_timeline(run)
    recv = run.get("recv") or []
    if ev is None or not samples or len(recv) < len(samples):
        return None
    segs: list[list] = []
    for s, r in zip(samples, recv):
        before = [th for t, th in ev if t <= float(r)]
        thr = before[-1] if before else ev[0][1]
        if segs and abs(segs[-1][0] - thr) <= THR_STEP:
            segs[-1][1].append(s)
        else:
            segs.append([thr, [s]])
    out = []
    for k, (thr, group) in enumerate(segs):
        v = straight_speed(group, skip_s=accel_s if k == 0 else SETTLE_S) if thr > 0.0 else None
        out.append(Segment(thr, group[0].t, group[-1].t, len(group), v, k == 0))
    return out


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
    brake: BrakeResult | None = None   # ブレーキの回: 当てはめた結果（2026-12-18 から）
    guard_hit: bool = False         # 安全ガードが途中で減速・停止させた（データはそのまま使う。理由は message に出す）
    # まっすぐ・ブレーキ: ラズパイが実際に出したスロットルごとの区間（記録に出した時刻があるとき。2026-12-18 から）。
    # None なら古い記録で、回全体を 1 つのスロットル（ラズパイが出した値の中央値）で計算している
    segments: list[Segment] | None = None

    @property
    def points(self) -> list[tuple[float, float]]:
        """速さの換算の当てはめに使う (実際に出したスロットル, 本当の速さ)。区間があれば区間ごと"""
        if self.segments is not None:
            return [(s.throttle, s.speed) for s in self.segments if s.speed and s.throttle > 0.0]
        return [(self.throttle, self.speed)] if self.speed else []

    @property
    def brake_ok(self) -> bool:
        """ブレーキの回で、approach_latency_s・brake_decel のおすすめに使える（止まるまで見届けた・当てはめが範囲の端でない・
        安全ガードが先に減速していない）"""
        return self.brake is not None and self.brake.usable and not self.guard_hit


def run_guard(cfg: dict) -> tuple[dict, dict, str]:
    """その回の安全ガードの値・自動補正の範囲・どこからの値か。記録に無い古い回は今の robot.yaml の値"""
    if cfg.get("safety"):
        ac = cfg.get("autocal") or {}
        return (guard_params(live=cfg["safety"]), {k: float(ac.get(k, v)) for k, v in AUTOCAL_DEFAULTS.items()},
                str(cfg.get("guard_source", "測ったときの値")))
    p, ac, src = robot_yaml_values()
    return p, ac, f"記録に無いので{src}"


def stop_on_camera_clock(run: dict) -> float | None:
    """止める指令を送った時刻（この PC の時計）を、画像の時刻（カメラ = ラズパイの時計）に直す。
    画像ごとに「受け取った時刻 − 撮った時刻」= 時計のずれ + 届くまでの時間。いちばん小さいものを時計のずれとみなす
    （届くまでの時間の分だけ、止める指令が早く送られたことになる → 遅れは長め = 安全側に出る）"""
    if run.get("stop_sent") is None:
        return None
    offs = [float(r) - float(s[0]) for r, s in zip(run.get("recv") or [], run.get("samples", []))]
    return float(run["stop_sent"]) - (min(offs) if offs else 0.0)


def analyze(run: dict) -> RunResult:
    """1 回分の記録から、本当の速さ・曲がり方を出す。ESP32 へ送った ‰ とパルス幅の記録があれば、それも見せる。
    安全ガードが途中で減速・停止させた回は、データを捨てずにそのまま使い、なぜそうなったかを数字で見せる（2026-12-18 から）"""
    r = _analyze(run)
    why = str(run.get("why", ""))
    if why.startswith("安全ガード") or (run.get("guard") or {}).get("hit"):
        r.guard_hit = True
        if r.kind in ("straight", "brake") and r.segments is None and r.speed:
            r.message += (f"\n    ※ この回は、ラズパイが実際に出したスロットルの時刻が記録に無いので、回全体をスロットル {r.throttle:.3f}"
                          "（ラズパイが出した値の中央値）で計算した。安全ガードが途中でスロットルを変えたので、速さは遅めに出ているかもしれない")
        p, _, src = run_guard(run["cfg"])
        txt = intervention_text(run, p, float(run["cfg"]["camera_xy"][0]), src)
        if txt:
            r.message += f"\n    安全ガード: {txt}"
    out = output_text(run.get("output"))
    if out:
        r.message += f"\n    出力: {out}"
    return r


def _analyze_brake(run: dict, samples: list[PoseSample], thr: float, note: str, accel_s: float) -> RunResult:
    why = str(run.get("why", ""))
    t_stop = stop_on_camera_clock(run)
    if t_stop is None:
        return RunResult("brake", False, thr, 0.0, message=f"止める指令の時刻が記録に無い（{why}）")
    pre = [s for s in samples if s.t <= t_stop]
    segs = throttle_segments(run, pre, accel_s)
    seg_lines = ""
    if segs is not None:
        good = [s for s in segs if s.speed is not None and s.throttle > 0.0]
        v, thr = (good[0].speed, good[0].throttle) if good else (None, thr)
        if len(segs) > 1:
            seg_lines = "\n    止める前に途中でスロットルが変わったので、実際に出したスロットルごとに区切った:" + "".join(
                f"\n      {s.text()}" for s in segs)
    else:
        v = straight_speed(pre, skip_s=accel_s)
    cfg = run["cfg"]
    b = brake_fit(samples, t_stop, skip_s=accel_s, still_s=float(cfg.get("brake_still_s", 0.8)),
                  still_move=float(cfg.get("stall_move", 0.03)))
    head = f"止める前の速さ {v:.3f} m/s（スロットル {thr:.3f}）。" if v is not None else ""
    if b is None:
        return RunResult("brake", v is not None, thr, 0.0, speed=v, segments=segs,
                         message=f"{head}ブレーキは測れなかった（{why}。止める指令の前後の画像が足りない）。もっと遠くから、もう一度" + seg_lines)
    msg = (f"{head}止める指令のとき {b.speed:.2f} m/s → 遅れ {b.delay:.2f} 秒のあと減速 {b.decel:.1f} m/s²、"
           f"止まるまで {b.distance:.2f}m 進んだ（約 {b.stop_time:.1f} 秒。距離から出した減速 {b.decel_from_dist:.1f} m/s²・"
           f"当てはめのずれ {b.rms * 100:.1f}cm。{why}）{note}") + seg_lines
    if not b.settled:
        msg += "\n    ※ 止まりきる前に記録が終わった（マーカーが見えなくなった・時間切れ）。止まるまでの距離は短めに出ている"
    if b.edge:
        msg += f"\n    ※ 当てはめが探す範囲の端に当たった（{b.edge}）。本当の値は範囲の外かもしれないので、ブレーキの値には使わない"
    return RunResult("brake", v is not None, thr, 0.0, speed=v, brake=b, message=msg, segments=segs)


def _with_segments(r: RunResult, segs: list[Segment], gain: float, db: float, why: str) -> RunResult:
    """区間ごとの速さを結果に入れる。速さを出せた最初の区間を、この回の代表（throttle・speed）にする"""
    good = [s for s in segs if s.speed is not None and s.throttle > 0.0]
    if good:
        r.ok, r.throttle, r.speed = True, good[0].throttle, good[0].speed
        r.message = (f"本当の速さ {r.speed:.3f} m/s（ラズパイが実際に出したスロットル {r.throttle:.3f}。今の換算では "
                     f"{gain * (r.throttle - db):.3f} m/s。{why}）")
    else:
        r.message = f"測れなかった（{why}。どの区間も走れた時間が短い）。もっと遠くから、もう一度"
    if len(segs) > 1:
        r.message += "\n    途中でスロットルが変わったので、実際に出したスロットルごとに区切った:"
        r.message += "".join(f"\n      {s.text()}" for s in segs)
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
    if kind == "brake":
        return _analyze_brake(run, samples, thr, note, accel_s)
    if kind == "straight":
        segs = throttle_segments(run, samples, accel_s)
        if segs is not None:
            return _with_segments(RunResult(kind, False, thr, steer, segments=segs), segs, gain, db, why)
        v = straight_speed(samples, skip_s=accel_s)
        if v is None:
            return RunResult(kind, False, thr, steer, message=f"測れなかった（{why}。走れた時間が短い）。もっと遠くから、もう一度")
        return RunResult(kind, True, thr, steer, speed=v,
                         message=f"本当の速さ {v:.3f} m/s（スロットル {thr:.3f}。今の換算では {gain * (thr - db):.3f} m/s。{why}）{note}")

    L = float(veh["wheelbase"])
    kappa0 = math.tan(steer * math.radians(float(veh["max_steer_deg"]))) / L
    # 壁に並べた何枚かのマーカーの記録（obs [[t, 前, 左, 番号]]・offsets。2026-12-18 から）があれば、それをまとめて使う
    offsets = {int(k): float(v) for k, v in (run.get("offsets") or {}).items()}
    if run.get("obs") and offsets:
        samples = [PoseSample(*o) for o in run["obs"]]
    r = turn_result(samples, L, steer, cam=tuple(cfg["camera_xy"]), kappa0=kappa0, skip_s=accel_s,
                    offsets=offsets if run.get("obs") else None)
    if r is None:
        return RunResult(kind, False, thr, steer,
                         message=f"測れなかった（{why}。向きが 10° も変わらなかった）。マーカーが画面の端に映るように置いて、もう一度")
    if not r.direction_ok:
        return RunResult(kind, False, thr, steer, turn=r, message="ハンドルと逆に曲がった。ESP32 のハンドルの向き（steer_invert）を確かめる")
    msg = (f"半径 {r.radius:.2f}m・本当の舵角 {r.steer_deg:.1f}°（いっぱいなら {r.max_steer_deg:.1f}°）・"
           f"回る速さ {math.degrees(abs(r.yaw_rate)):.0f}°/秒・速さ {r.speed:.2f} m/s"
           f"（向きが {abs(r.sweep_deg):.0f}° 変わる間を測った。使ったマーカー {'・'.join(map(str, r.marker_ids))} 番。"
           f"方向のずれ {r.bearing_err_deg:.2f}°。{why}）{note}")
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
    # ブレーキの回の、止める前の速さも使う（まっすぐ走っている間は同じ。2026-12-18 から）
    # 安全ガードが途中でスロットルを変えた回は、実際に出したスロットルごとの区間で使う（区間の記録が無い古い回は回全体で）
    speed_runs = [r for r in results if r.ok and r.kind in ("straight", "brake")]
    straight = [pt for r in speed_runs for pt in r.points]
    turns = [r for r in results if r.ok and r.kind == "turn"]
    # ブレーキの値（approach_latency_s・brake_decel）は、使える回だけから出す。使わない回も、理由をつけて見せる
    brake_runs = [r for r in results if r.kind == "brake" and r.brake is not None]
    brakes = [r.brake for r in brake_runs if r.brake_ok]
    out: list[str] = []
    for r in results:
        if r.stalled:
            out.append(f"※ {r.kind} の回で、スロットル {r.throttle:.3f} では動かなかった。min_throttle を上げるか相談する")
    if not straight and not turns and not brake_runs:
        return out + ["測れた回が無いので、おすすめの値は出せない"]
    out.append("=== 結果 ===")
    if vbats:
        out.append(f"  電池 {min(vbats):.2f}〜{max(vbats):.2f} V で測った（電池が減ると遅くなる）")
    for r in speed_runs:
        for thr, v in r.points:
            mark = ""
            if r.segments is None and r.guard_hit:
                mark = "（スロットルは指令の値。安全ガードが途中で変えたので、速さは遅めかもしれない）"
            elif r.segments is not None and len(r.segments) > 1:
                mark = "（実際に出したスロットルの区間）"
            out.append(f"  まっすぐ  スロットル {thr:.3f} → 本当の速さ {v:.3f} m/s（今の換算 {old_gain * (thr - old_db):.3f} m/s）{mark}")
        for s in (r.segments or []):
            if s.speed is None:
                out.append(f"            ※ {s.text()}")
    for r in brake_runs:
        b = r.brake
        out.append(f"  ブレーキ  {b.speed:.2f} m/s から → 遅れ {b.delay:.2f} 秒・減速 {b.decel:.1f} m/s²・止まるまで {b.distance:.2f}m")
        if r.guard_hit:
            out.append(f"            ※ 安全ガードが先に減速したので、止める指令からのブレーキの値には使っていない（止める指令のときの速さ "
                       f"{b.speed:.2f} m/s・遅れ {b.delay:.2f} 秒・減速 {b.decel:.1f} m/s² は、ガードが減速させたあとの値。理由は回ごとの行）")
        elif not b.settled:
            out.append("            ※ 止まりきる前に記録が終わったので、ブレーキの値には使っていない")
        elif b.edge:
            out.append(f"            ※ 当てはめが探す範囲の端に当たった（{b.edge}）ので、ブレーキの値には使っていない")
    if brake_runs and not brakes:
        out.append("  ※ ブレーキの値に使える回が無いので、approach_latency_s・brake_decel のおすすめは出さない。測り直す")
    n_hit = sum(1 for r in results if r.guard_hit)
    if n_hit:
        out.append(f"  ※ {n_hit} 回は安全ガードが途中で減速・停止させた。その回のデータもそのまま使っている（理由は回ごとの行）。"
                   "実際に出したスロットルの時刻を記録した回は、スロットルごとの区間に分けて使う。記録が無い古い回は、速さが遅めに出ていることがある")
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
    brake_rec = recommend_brake(brakes)
    if brake_rec:
        lat, dec, why_lat, why_dec = brake_rec
        out.append(f"    safety.approach_latency_s: {lat:.2f}   # {why_lat}")
        out.append(f"    safety.brake_decel: {dec:.1f}          # {why_dec}")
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
    if straight:
        out.append("")
        out += consistency_lines(cfg, rec, straight, brakes, brake_rec)
    return out


BRAKE_SAFETY = 0.8     # おすすめの brake_decel = 測った減速（いちばん弱い回）のこの割合（床・電池・タイヤで変わるので）


def recommend_brake(brakes: list[BrakeResult]) -> tuple[float, float, str, str] | None:
    """測ったブレーキから、safety.approach_latency_s・brake_decel のおすすめ（安全側）。(遅れ, 減速, 理由, 理由)。
    遅れ: いちばん長い回 + LiDAR の 0.13 秒（安全ガードは LiDAR で気づいてから止めるため）。0.05 秒きざみで切り上げ。
      測った遅れは PC → ラズパイの通信の分も入っている（安全ガードが止めるときは通信を通らない）ので、長めになる = 安全側。
    減速: 当てはめた値と、止まるまでの距離から出した値の小さいほう。いちばん弱い回の 8 割。0.1 きざみで切り下げ"""
    if not brakes:
        return None
    worst_delay = max(b.delay for b in brakes)
    weakest = min(min(b.decel, b.decel_from_dist) for b in brakes)
    lat = up(worst_delay + LIDAR_DELAY_S, 0.05)
    dec = max(0.1, down(weakest * BRAKE_SAFETY, 0.1))
    n = f"{len(brakes)} 回のうち" if len(brakes) > 1 else ""
    return (lat, dec, f"{n}いちばん長い遅れ {worst_delay:.2f} 秒 + LiDAR の遅れ {LIDAR_DELAY_S} 秒",
            f"{n}いちばん弱い減速 {weakest:.2f} m/s² の {BRAKE_SAFETY:.0%}")


def _mark(ok: bool) -> str:
    return "OK    " if ok else "要確認"


def consistency_lines(cfg: dict, rec: Recommendation, straight: list[tuple[float, float]], brakes: list[BrakeResult],
                      brake_rec: tuple[float, float, str, str] | None) -> list[str]:
    """測った速さ・ブレーキで、運行（Nav2・安全ガード・自動補正・/odom）が思っている通りに動くかを確かめる（2026-12-18 から）。
    1 行ずつ OK / 要確認。値は、速さはおすすめの換算（測った値）、運行側は測ったときの robot.yaml・安全ガードの値"""
    sm = cfg["speed_model"]
    gain0, db0 = float(sm["gain_mps"]), float(sm["deadband"])
    min_speed0 = float(sm.get("min_speed", 0.0))
    p, ac, src = run_guard(cfg)
    cruise_cmd = float(cfg["nav2_desired_linear_vel"])
    out = ["=== 測るときと運行のずれ（測った値で、運行が思っている通りに動くか）===",
           f"  安全ガードの値: stop_distance {p['stop_distance']:.2f}・slow_distance {p['slow_distance']:.2f}・"
           f"speed_gain {p['speed_gain']:.2f}・approach_latency_s {p['approach_latency_s']:.2f}・brake_decel "
           f"{p['brake_decel']:.1f}（{src}）"]
    if brake_rec:
        lat_m, dec_m = brake_rec[0], brake_rec[1]
        out.append(f"  ブレーキは測った値（おすすめの値: 遅れ {lat_m:.2f} 秒・減速 {dec_m:.1f} m/s²）で計算する")
    else:
        lat_m, dec_m = float(p["approach_latency_s"]), float(p["brake_decel"])
        out.append("  ブレーキはまだ測っていないので、今の値で計算する（marker_check brake スロットル で測る）")

    # 1. 速さ: Nav2 の巡航と、いちばん弱いスロットル
    max_thr = max(t for t, _ in straight)
    cruise_thr = db0 + cruise_cmd / gain0
    extra = "（測ったスロットルより強いので、当てはめた換算からの見積もり）" if cruise_thr > max_thr + 0.01 else ""
    ok = abs(rec.cruise_speed / cruise_cmd - 1.0) <= 0.15
    out.append(f"  {_mark(ok)} 速さ（巡航）: Nav2 の desired_linear_vel {cruise_cmd:.2f} m/s の指令はスロットル {cruise_thr:.3f}。"
               f"実機はそこで {rec.cruise_speed:.2f} m/s{extra}")
    floor_thr = max(float(sm["min_throttle"]), db0 + min_speed0 / gain0) if gain0 > 0 else float(sm["min_throttle"])
    near = [v for t, v in straight if abs(t - floor_thr) <= 0.003]
    floor_real = statistics.median(near) if near else rec.gain_mps * (floor_thr - rec.deadband)
    floor_model = gain0 * (floor_thr - db0)
    how = f"測った {len(near)} 回" if near else "当てはめた換算"
    ok = floor_model > 0 and abs(floor_real / floor_model - 1.0) <= 0.15
    out.append(f"  {_mark(ok)} 速さ（いちばん遅い）: ラズパイがいちばん弱く出すスロットル {floor_thr:.3f} で、実機は {floor_real:.2f} m/s"
               f"（{how}）。robot.yaml の換算では {floor_model:.2f} m/s"
               + (f"（{floor_real / floor_model:.1f} 倍）" if floor_model > 0 else "")
               + f"。Nav2 のいちばん遅い速さ min_approach_linear_velocity は {float(cfg['nav2_min_approach_linear_velocity']):.2f} m/s")

    # 2. 止まる距離: 安全ガードが止める距離と、実際に止まるのに要る距離
    for label, v, thr in (("いちばん遅い", floor_real, floor_thr), ("巡航", rec.cruise_speed, cruise_thr)):
        if v <= 0:
            continue
        stop_d, slow_d, _ = guard_straight(p, thr, v)     # approach_window_s が 0 なら、本物と同じく近づく速さを使わない
        basis = " LiDAR の近づく速さから" if guard_uses_approach(p) else "（approach_window_s が 0 なので、近づく速さを使わずに）"
        stop_gain = float(p["stop_distance"]) + float(p["speed_gain"]) * thr
        brake = v * lat_m + v * v / (2.0 * dec_m)
        left, left_gain = stop_d - brake, stop_gain - brake
        ok = left >= float(p["stop_distance"]) - 0.05 and brake_rec is not None
        out.append(f"  {_mark(ok)} 止まる距離（{label} {v:.2f} m/s）: 止まるのに要るのは {brake:.2f}m。安全ガードは{basis}"
                   f"前端から {stop_d:.2f}m で止め、物まで {left:.2f}m 残る" + ("（ぶつかる）" if left < 0 else "")
                   + f"。減速を始めるのは {slow_d:.2f}m" + ("" if brake_rec else "（ブレーキが未測定）"))
        ok = left_gain >= 0.0
        out.append(f"  {_mark(ok)}   近づく速さがまだ出ないとき（走り出し直後・物が急に現れたとき）は stop_distance + speed_gain × "
                   f"スロットル = {stop_gain:.2f}m で止め、物まで {left_gain:.2f}m" + ("（ぶつかる）" if left_gain < 0 else ""))
        if label == "いちばん遅い":
            out.append("           ※ いちばん弱いスロットルでは、減速の区間でもスロットルは下がらない（min_throttle）。止まれるかは止まる距離だけで決まる")

    # 3. 走りながらの自動補正で直せる範囲か
    ratios = [v / (gain0 * (t - db0)) for t, v in straight if gain0 * (t - db0) > 0]
    if ratios:
        lo, hi = min(ratios), max(ratios)
        ok = ac["scale_min"] <= lo and hi <= ac["scale_max"]
        out.append(f"  {_mark(ok)} 自動補正: 本当の速さ ÷ robot.yaml の換算 = {lo:.2f}〜{hi:.2f} 倍。autocal の範囲は "
                   f"{ac['scale_min']}〜{ac['scale_max']} 倍" + ("" if ok else "。範囲の外なので、走りながらでは直しきれない（端で頭打ち）"))
        # 4. /odom のずれ（オドメトリは、ラズパイが出したスロットルを robot.yaml の換算で速さにする）
        r = statistics.median(ratios)
        odom = 1.0 / r
        odom_ac = 1.0 / r * min(ac["scale_max"], max(ac["scale_min"], r))
        ok = abs(odom - 1.0) <= 0.05
        out.append(f"  {_mark(ok)} /odom: 実機が 1m 進むと、今の robot.yaml では /odom は {odom:.2f}m（{(odom - 1) * 100:+.0f}%）。"
                   f"自動補正を使っても {odom_ac:.2f}m（{(odom_ac - 1) * 100:+.0f}%）")
        fit = [rec.gain_mps * (t - rec.deadband) / v for t, v in straight if v > 0]
        worst = max(abs(f - 1.0) for f in fit)
        out.append(f"  {_mark(worst <= 0.05)}   おすすめの値を書けば、測った回では /odom のずれは最大 {worst * 100:.0f}%")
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
        label = {"straight": "まっすぐ", "brake": "ブレーキ"}.get(r.kind, f"曲がる（ハンドル {float(run['steer']):+.2f}）")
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
