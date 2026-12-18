"""ArUco マーカーで測った「マーカーまでの距離と方向」の並びから、本当の速さと曲がり方を出す計算（marker_check が使う）。
ROS に依存しない。

marker_check は、カメラの画像ごとに、カメラから見たマーカーの位置 (前, 左) を記録する。
距離と方向は、マーカーが小さく映っていても正確に分かる（マーカーから出す車の向きは、小さいとぶれるので使わない）。
  - まっすぐ: マーカーに近づいた距離 ÷ 時間 → 本当の速さ。いくつかのスロットルで測って gain_mps・deadband を出す（agv_main の speed_fit）
  - 曲がる:   車は円の上を走る（drive_model・シミュレーターと同じ自転車モデル。車体の中心で 曲率 κ = tan(舵角) / L）。
              最初の画像の車の位置を原点にして、κ・マーカーの位置・画像ごとの進んだ距離を、見えた距離と方向に合うよう
              最小二乗で求める → 本当の舵角 = atan(L · κ)、回る速さ ω = κ · 速さ
              （C270 は左右の画角が約 45° と狭く、マーカーが映っている間に向きは 30° くらいしか変わらないので、
                マーカーから出した車の位置に円を当てはめるやり方では足りない）
  - 止まっている: スロットルを出しているのにマーカーの位置が変わらない → モーターが回っていない（焼けないよう、すぐ止める）
  - ブレーキ: 止める指令を送ったあとも記録を続け、「遅れの間はそのままの速さ → 一定の減速で止まる」を当てはめる
              → 止める指令のときの速さ・減速が始まるまでの遅れ・減速 [m/s²]・止まるまでに進んだ距離（2026-12-18 から）
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass
class PoseSample:
    t: float     # 画像を撮った時刻 [s]（カメラの時刻。差だけ使う）
    x: float     # カメラから見たマーカーの位置 [m]（車体の向きで、前が +x・左が +y）
    y: float
    id: int = 0  # どのマーカーか（曲がる回で、壁に並べて貼った何枚かを使うとき。2026-12-18 から）


def straight_speed(samples: list[PoseSample], skip_s: float = 1.0, min_span_s: float = 0.8) -> float | None:
    """まっすぐ走ったときの本当の速さ [m/s]。走り出しの skip_s 秒（加速中）は使わない。
    使える時間が min_span_s 秒より短い・ほとんど動いていなければ None"""
    if len(samples) < 3:
        return None
    t0 = samples[0].t + skip_s
    use = [s for s in samples if s.t >= t0]
    if len(use) < 3 or use[-1].t - use[0].t < min_span_s:
        return None
    p = np.array([[s.x, s.y] for s in use])
    d = p[-1] - p[0]
    n = float(np.hypot(*d))
    if n < 0.02:
        return None
    along = (p - p[0]) @ (d / n)                     # 進んだ向きに沿った距離
    t = np.array([s.t for s in use])
    return float(abs(np.polyfit(t - t[0], along, 1)[0]))


def _arc(kappa: float, s: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """原点から +x 向きに、曲率 kappa の円の上を s [m] 進んだ位置と向き"""
    th = kappa * s
    if abs(kappa) < 1e-6:
        return s, 0.5 * kappa * s * s, th
    return np.sin(th) / kappa, (1.0 - np.cos(th)) / kappa, th


SIGMA_RANGE = 0.02      # 距離のぶれ（距離の 2%）
SIGMA_BEARING = 0.004   # 方向のぶれ [rad]（約 0.2°）


def _observe(kappa: float, mx: float, my: float, s: np.ndarray, cam: tuple[float, float]):
    """進んだ距離 s のときに、カメラから見えるはずのマーカーの (距離, 方向)"""
    x, y, th = _arc(kappa, s)
    dx, dy = mx - x, my - y
    c, sn = np.cos(th), np.sin(th)
    bx = c * dx + sn * dy - cam[0]
    by = -sn * dx + c * dy - cam[1]
    return np.hypot(bx, by), np.arctan2(by, bx)


def _residual(kappa, mx, my, s, cam, r_meas, b_meas) -> np.ndarray:
    r, b = _observe(kappa, mx, my, s, cam)
    db = (b - b_meas + np.pi) % (2 * np.pi) - np.pi
    return np.concatenate([(r - r_meas) / (SIGMA_RANGE * r_meas), db / SIGMA_BEARING])


def _unwrap_laps(s: np.ndarray, kappa: float) -> np.ndarray:
    """円の上の進んだ距離は 1 周（2π/|κ|）ずれても同じ所になる。画像ごとに、前の画像にいちばん近い周に直す"""
    if abs(kappa) < 1e-6:
        return s
    lap = 2.0 * math.pi / abs(kappa)
    out = s.copy()
    for i in range(1, len(out)):
        out[i] = out[i - 1] + ((out[i] - out[i - 1] + lap / 2) % lap - lap / 2)
    return out


def _wall_xy(mx, my, alpha, off):
    """壁に並べたマーカーの位置。(mx, my) = 基準のマーカー（off 0）、off = 基準から壁に沿って左へ [m]
    （壁に向かって見たとき）、alpha = 壁の左向きが、最初の車の左向き（+y）から回っている角 [rad]"""
    return mx - off * np.sin(alpha), my + off * np.cos(alpha)


def fit_arc(samples: list[PoseSample], cam: tuple[float, float], kappa0: float,
            iters: int = 50, offsets: dict[int, float] | None = None) -> tuple[float, np.ndarray, np.ndarray] | None:
    """(曲率 κ, 画像ごとの進んだ距離 s, 当てはめたあとのずれ) を求める。画像が 6 枚未満なら None。
    offsets（マーカーの番号 → 基準のマーカーから壁に沿って左へ [m]）を渡すと、壁に並べた何枚かのマーカーをまとめて使う。
    同じ時刻の位置は同じ画像のもの（進んだ距離は 1 つ）。2 つ以上の番号が写っていれば、壁の向きも未知数に入れる。
    s は画像ごと（時刻の早い順）、ずれは [距離のずれ（位置ごと）, 方向のずれ（位置ごと）]"""
    if not samples:
        return None
    times = sorted({p.t for p in samples})
    nf, n = len(times), len(samples)
    if nf < 6:
        return None
    at = {t: i for i, t in enumerate(times)}
    fi = np.array([at[p.t] for p in samples])
    off = np.array([float(offsets.get(p.id, 0.0)) if offsets else 0.0 for p in samples])
    free_alpha = offsets is not None and len({p.id for p in samples}) >= 2
    f = np.array([[p.x, p.y] for p in samples])
    r_meas, b_meas = np.hypot(f[:, 0], f[:, 1]), np.arctan2(f[:, 1], f[:, 0])
    j0 = int(np.argmin(fi))
    kappa, mx, my = float(kappa0), float(cam[0] + f[j0, 0]), float(cam[1] + f[j0, 1] - off[j0])
    # 進んだ距離の初めの値: 曲率 kappa0 の円の上で、画像ごとにいちばん合う所を探す
    grid = np.arange(0.0, 4.0, 0.005)
    kx, ky = _wall_xy(mx, my, 0.0, off)
    rg, bg = _observe(kappa, kx[:, None], ky[:, None], grid[None, :], cam)
    cost_obs = ((rg - r_meas[:, None]) / (SIGMA_RANGE * r_meas[:, None])) ** 2 \
        + (((bg - b_meas[:, None] + np.pi) % (2 * np.pi) - np.pi) / SIGMA_BEARING) ** 2
    cost = np.zeros((nf, len(grid)))
    np.add.at(cost, fi, cost_obs)
    s = _unwrap_laps(grid[np.argmin(cost, axis=1)], kappa)
    s -= s[0]
    # レーベンバーグ・マーカート法（未知数: κ, 基準のマーカーの位置 2 つ, [壁の向き], 2 枚目からの進んだ距離）
    k0 = 4 if free_alpha else 3
    p = np.concatenate([[kappa, mx, my] + ([0.0] if free_alpha else []), s[1:]])

    def res(q):
        x, y = _wall_xy(q[1], q[2], q[3] if free_alpha else 0.0, off)
        return _residual(q[0], x, y, np.concatenate([[0.0], q[k0:]])[fi], cam, r_meas, b_meas)

    r = res(p)
    lam = 1e-3
    h = 1e-6
    rows = np.arange(n)[fi >= 1]
    cols = k0 + fi[fi >= 1] - 1
    for _ in range(iters):
        J = np.zeros((2 * n, len(p)))
        for k in range(k0):
            q = p.copy()
            q[k] += h
            J[:, k] = (res(q) - r) / h
        q = p.copy()
        q[k0:] += h
        d = (res(q) - r) / h                       # 進んだ距離 s_i は、その画像に写った位置のずれにしか効かない
        J[rows, cols] = d[rows]
        J[n + rows, cols] = d[n + rows]
        A = J.T @ J
        g = J.T @ r
        improved = False
        for _ in range(10):
            try:
                step = np.linalg.solve(A + lam * np.diag(np.diag(A) + 1e-9), -g)
            except np.linalg.LinAlgError:
                break
            r_new = res(p + step)
            if r_new @ r_new < r @ r:
                p, r = p + step, r_new
                lam = max(1e-9, lam / 3)
                improved = True
                break
            lam *= 4
        if not improved or np.max(np.abs(step)) < 1e-7:
            break
    return float(p[0]), _unwrap_laps(np.concatenate([[0.0], p[k0:]]), float(p[0])), r


@dataclass
class TurnResult:
    radius: float          # 曲がる半径 [m]（車体の中心）
    sweep_deg: float       # 測れた間に向きが変わった量 [度]（左回りが +）
    yaw_rate: float        # 回る速さ [rad/s]（左回りが +）
    speed: float           # 曲がっている間の速さ [m/s]
    steer_deg: float       # 本当の舵角 [度]
    max_steer_deg: float   # ハンドルいっぱい（steer 1.0）のときの舵角 [度]（舵角はハンドルの量に比例するとして）
    bearing_err_deg: float  # 当てはめたあとの方向のずれ（平均）[度]。大きければ測り直す
    direction_ok: bool     # 曲がった向きがハンドルの向きと合っている
    marker_ids: tuple = ()  # 当てはめに使ったマーカーの番号


def turn_result(samples: list[PoseSample], wheelbase: float, steer: float, cam: tuple[float, float] = (0.0, 0.0),
                kappa0: float | None = None, skip_s: float = 0.5, min_sweep_deg: float = 10.0,
                offsets: dict[int, float] | None = None) -> TurnResult | None:
    """ハンドル steer（-1〜1、左が +）で前に走ったときの曲がり方。cam = 車体の中心から見たカメラの位置 (前, 左) [m]。
    kappa0 = 今の robot.yaml で思っている曲率（当てはめの初めの値）。測れた向きの変化が min_sweep_deg より小さければ None。
    offsets を渡すと、壁に並べた何枚かのマーカー（samples の id）をまとめて使う（fit_arc）"""
    if abs(steer) < 1e-3:
        return None
    if kappa0 is None:
        kappa0 = math.copysign(math.tan(math.radians(25.0)) / wheelbase, steer)
    fit = fit_arc(samples, cam, kappa0, offsets=offsets)
    if fit is None:
        return None
    kappa, s, r = fit
    sweep = kappa * float(s[-1] - s[0])
    if abs(math.degrees(sweep)) < min_sweep_deg or abs(kappa) < 1e-6:
        return None
    t = np.array(sorted({p.t for p in samples}))   # 画像ごとの時刻（s と同じ並び）
    steady = t >= t[0] + skip_s
    if steady.sum() < 3:                     # マーカーが映っている時間が短い → 後ろ半分（加速が終わっている側）で出す
        steady = np.arange(len(t)) >= len(t) // 2
    if steady.sum() >= 2 and t[steady][-1] > t[steady][0]:
        v = float(np.polyfit(t[steady] - t[steady][0], s[steady], 1)[0])
    else:
        v = float(s[-1] - s[0]) / max(1e-3, float(t[-1] - t[0]))
    n = len(samples)
    b_err = math.degrees(float(np.sqrt(np.mean((r[n:] * SIGMA_BEARING) ** 2))))
    delta = math.degrees(math.atan(wheelbase * abs(kappa)))
    return TurnResult(radius=1.0 / abs(kappa), sweep_deg=math.degrees(sweep), yaw_rate=kappa * v, speed=v,
                      steer_deg=delta, max_steer_deg=delta / abs(steer), bearing_err_deg=b_err,
                      direction_ok=(kappa > 0) == (steer > 0) and v > 0,
                      marker_ids=tuple(sorted({p.id for p in samples})))


def is_stalled(samples: list[PoseSample], stall_s: float = 1.0, min_move: float = 0.03) -> bool:
    """走り出してからの位置の並びで、最後の stall_s 秒に min_move [m] も動いていなければ True（モーターが回っていない）。
    1 枚ごとの位置は数 cm ぶれるので、最後の stall_s 秒を前半と後半に分け、それぞれの平均の位置の差で見る
    （いちばん遅い 0.1 m/s でも、前半と後半の平均は約 0.055 m はなれる。ぶれ 1cm でも止まっているときの差は 3cm に届かない）。
    まだ stall_s 秒ぶんの記録が無ければ False"""
    if len(samples) < 4 or samples[-1].t - samples[0].t < stall_s:
        return False
    recent = [s for s in samples if s.t >= samples[-1].t - stall_s]
    if len(recent) < 4:
        return False
    p = np.array([[s.x, s.y] for s in recent])
    half = len(p) // 2
    return float(np.hypot(*(p[half:].mean(axis=0) - p[:half].mean(axis=0)))) < min_move


def stall_samples(obs: list[PoseSample]) -> list[PoseSample]:
    """何枚かのマーカーの記録から、動いたかどうか（is_stalled）を見るための 1 枚分の並び。
    いちばん新しい画像に写っているマーカーのうち、記録がいちばん多いもの（違うマーカーの位置を混ぜると、止まっていても
    動いたように見える）"""
    if not obs:
        return []
    latest = {p.id for p in obs if p.t == obs[-1].t}
    counts = {i: sum(1 for p in obs if p.id == i) for i in latest}
    best = max(sorted(counts), key=lambda i: counts[i])
    return [PoseSample(p.t, p.x, p.y) for p in obs if p.id == best]


def _up(x: float, step: float = 0.01) -> float:
    return math.ceil(x / step - 1e-9) * step


@dataclass
class Recommendation:
    gain_mps: float
    deadband: float
    max_steer_deg: float | None
    floor_speed: float            # いちばん弱いスロットル（min_throttle）で出る本当の速さ [m/s]
    floor_moves: bool             # いちばん弱いスロットルで車が動く（deadband より強い）
    cruise_speed: float           # 今の巡航（desired_linear_vel）と同じ強さで出る本当の速さ [m/s]
    min_speed: float              # robot.yaml の speed_model.min_speed
    nav2_min_approach: float      # nav2_params.yaml の min_approach_linear_velocity
    nav2_scaling_min: float       # nav2_params.yaml の regulated_linear_scaling_min_speed
    turning_radius: float | None  # nav2_params.yaml の minimum_turning_radius（余裕 0.05 m を足した値）


def recommend(gain: float, deadband: float, max_steer_deg: float | None, *, min_throttle: float, wheelbase: float,
              old_gain: float, old_deadband: float, cruise_now: float = 0.40,
              approach_now: float = 0.12, scaling_min_now: float = 0.15) -> Recommendation:
    """測った値から、robot.yaml と nav2_params.yaml に書く値を出す。
    Nav2 のいちばん遅い速さは、いちばん弱いスロットルで出る速さより遅くしない（遅い指令は下限まで上がるだけで、
    Nav2 が思っている速さと本当の速さがずれるため）。今の値のほうが速ければ今のまま"""
    floor = gain * (min_throttle - deadband)
    cruise_thr = old_deadband + cruise_now / old_gain
    cruise = gain * (cruise_thr - deadband)
    radius = None
    if max_steer_deg:
        radius = _up(wheelbase / math.tan(math.radians(max_steer_deg)) + 0.05)
    return Recommendation(
        gain_mps=gain, deadband=deadband, max_steer_deg=max_steer_deg,
        floor_speed=floor, floor_moves=floor > 0.0, cruise_speed=cruise,
        min_speed=_up(max(floor, 0.0)),
        nav2_min_approach=max(approach_now, _up(max(floor, 0.0))),
        nav2_scaling_min=max(scaling_min_now, _up(max(floor, 0.0))),
        turning_radius=radius,
    )


@dataclass
class BrakeResult:
    speed: float            # 止める指令を送ったときの速さ [m/s]
    delay: float            # 止める指令から減速が始まるまで [s]（PC → ラズパイ → ESP32 → ESC の遅れ。当てはめた値）
    decel: float            # 減速 [m/s²]（当てはめた値）
    distance: float         # 止める指令から止まるまでに進んだ距離 [m]（止まったあとの位置から。当てはめではない）
    decel_from_dist: float  # 進んだ距離と遅れから出した減速 [m/s²]（= 速さ² / (2 × (距離 − 速さ × 遅れ))）
    stop_time: float        # 止める指令から止まるまで [s]（当てはめた値）
    rms: float              # 当てはめたあとのずれ [m]
    settled: bool           # 止まったのを見届けた（最後に still_s 秒動いていない）
    edge: str = ""          # 当てはめが探す範囲の端に当たった（信用できない）ときの説明。"" なら端ではない

    @property
    def usable(self) -> bool:
        """おすすめの値に使える（止まるまで見届けて、当てはめが範囲の端に当たっていない）"""
        return self.settled and not self.edge


def _along(samples: list[PoseSample], ref: list[PoseSample]) -> np.ndarray:
    """ref の最初の位置から、進んだ向き（ref の最初→最後でマーカーが近づいた向き）に沿って進んだ距離"""
    p = np.array([[s.x, s.y] for s in samples])
    r = np.array([[s.x, s.y] for s in ref])
    d = r[0] - r[-1]
    n = float(np.hypot(*d))
    u = d / n if n > 1e-6 else np.array([1.0, 0.0])
    return (r[0] - p) @ u


def _brake_model(u: np.ndarray, v0: float, tau: np.ndarray, a: np.ndarray) -> np.ndarray:
    """止める指令から u 秒後に進んだ距離（遅れ tau の間はそのままの速さ、そのあと一定の減速 a で止まる）。
    tau・a の全部の組について出す（形: tau × a × u）"""
    u = u[None, None, :]
    tau = tau[:, None, None]
    a = a[None, :, None]
    w = np.minimum(np.clip(u - tau, 0.0, None), v0 / a)
    return v0 * np.minimum(u, tau) + v0 * w - 0.5 * a * w * w


def brake_fit(samples: list[PoseSample], t_stop: float, skip_s: float = 0.7, pre_s: float = 0.6,
              still_s: float = 0.8, still_move: float = 0.03) -> BrakeResult | None:
    """止める指令（カメラの時計で t_stop）の前後の記録から、ブレーキの効き方を出す。
    前: 止める指令の前 pre_s 秒（走り出しの skip_s 秒は使わない）に直線を当てはめて、そのときの位置と速さ。
    後: 遅れ（0〜2 秒・0.01 秒きざみ）と減速（0.2〜12 m/s²・0.05 きざみ）の組を全部試し、いちばん合う組（最小二乗）。
    いちばん合う組が範囲の端（遅れ 0 か 2 秒近く・減速 0.2 か 12 近く）なら、本当の値は範囲の外かもしれないので edge に書く。
    止める指令の前が 2 枚・後が 3 枚に足りない・止める前にほとんど動いていなければ None"""
    if not samples:
        return None
    pre = [s for s in samples if t_stop - pre_s <= s.t <= t_stop and s.t >= samples[0].t + skip_s]
    if len(pre) < 2:
        pre = [s for s in samples if s.t <= t_stop][-3:]
    post = [s for s in samples if s.t > t_stop]
    if len(pre) < 2 or len(post) < 3:
        return None
    ref = [s for s in samples if s.t <= t_stop]
    tp = np.array([s.t for s in pre]) - t_stop
    v0, s0 = (float(c) for c in np.polyfit(tp, _along(pre, ref), 1))
    if v0 <= 0.02:
        return None
    s_post = _along(post, ref) - s0
    u = np.array([s.t for s in post]) - t_stop
    tau = np.arange(0.0, 2.0, 0.01)
    a = np.arange(0.2, 12.0, 0.05)
    err = ((_brake_model(u, v0, tau, a) - s_post[None, None, :]) ** 2).mean(axis=2)
    i, j = np.unravel_index(int(np.argmin(err)), err.shape)
    d_tau, d_a = float(tau[i]), float(a[j])
    edges = []
    if i == 0 or i == len(tau) - 1:
        edges.append(f"遅れが探す範囲（{tau[0]:.0f}〜{tau[-1]:.2f} 秒）の端 {d_tau:.2f} 秒")
    if j == 0 or j == len(a) - 1:
        edges.append(f"減速が探す範囲（{a[0]:.1f}〜{a[-1]:.2f} m/s²）の端 {d_a:.2f} m/s²")
    # 止まったかは、marker_check が記録を止めたときと同じ見分け（brake_still。同じ still_s・still_move を渡す）
    settled = brake_still(post, still_s, still_move)
    tail = s_post[u >= u[-1] - still_window(post, still_s)]
    dist = float(tail.mean()) if settled else float(s_post[-1])
    coast = dist - v0 * d_tau
    return BrakeResult(speed=v0, delay=d_tau, decel=d_a, distance=dist,
                       decel_from_dist=v0 * v0 / (2.0 * coast) if coast > 0.01 else float("inf"),
                       stop_time=d_tau + v0 / d_a, rms=math.sqrt(float(err[i, j])), settled=settled,
                       edge="・".join(edges))


def still_window(post: list[PoseSample], still_s: float, min_frames: int = 4) -> float:
    """止まったかを見る間 [s]: still_s と「画像の間（中央値）× (min_frames + 0.5)」の長いほう"""
    if len(post) < 2:
        return still_s
    dt = float(np.median(np.diff([s.t for s in post])))
    return max(still_s, dt * (min_frames + 0.5))


def brake_still(post: list[PoseSample], still_s: float, min_move: float, min_frames: int = 4) -> bool:
    """止める指令のあと、車が止まったか。is_stalled は見る間に 4 枚以上の画像が要るので、見る間を
    「still_s」と「画像の間（中央値）× (min_frames + 0.5)」の長いほうにする（5 枚/秒で画像の間がぶれても 4 枚入るように）"""
    if len(post) < min_frames:
        return False
    window = still_window(post, still_s, min_frames)
    return post[-1].t - post[0].t >= window and is_stalled(post, window, min_move)
