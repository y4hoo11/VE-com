"""実機の本当の速さと曲がり方を、ArUco マーカーで測る道具（2026-12-16 から）。

robot.yaml の speed_model（gain_mps・deadband）と vehicle.max_steer_deg を実機に合わせ、
シミュレーターと Nav2 の速さ・曲がり方を実機に近づけるために使う。

PC1 の ve_con_ros2 コンテナの中で動かす。ラズパイは start_robot.sh measure で起動しておく（走りながらの自動補正を止める）。
run_pc1.sh・Web の手動操縦・drive_window は止める（cmd_vel がぶつかる）:

    docker exec -it ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh            # 聞きながら全部測る
    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh look           # 今の様子（走らない）
    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh straight 0.13  # まっすぐを 1 回
    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh turn 1.0       # 曲がるを 1 回（左いっぱい）
    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh brake 0.10     # ブレーキを 1 回
    docker exec ve_con_ros2 bash /workspace/ros2_ws/run_marker_check.sh report         # 今日の回をまとめる

測った回は 1 回ずつ marker_check.out_dir/<日付>/ に JSON で残る（PC1 では edge_ai/ros2_ws/marker_runs/）。
ラズパイが ESP32 へ送った ‰ と ESC のパルス幅（robot_info の drive）も、その回の output に残る（2026-12-18 から）。

用意: マーカー（marker_check.marker_id。ふつうは 0 番、一辺 25cm）を壁に貼る。下辺の高さは 5cm（marker_z = 中心の高さ）。
      曲がる回のために、同じ大きさ・高さの 1 番と 2 番を、壁に向かって左から 2・0・1 番の並びで、中心どうし 1 m あけて貼る
      （marker_check.marker_ids・marker_offsets。2026-12-18 から）。まっすぐ・ブレーキの回は 0 番だけを使う

やり方:
  1. まっすぐ: 車をマーカーの正面に、マーカーへまっすぐ向けて置く（どこまで離すかは look が出す。ふつう 2.7〜3.5m）。
     決まったスロットルで近づき、安全ガードが減速を始める少し手前で止まる。スロットルを変えて何回か測る
  2. ブレーキ: まっすぐと同じに置く。近づいて、止める指令を送ったあとも、車が止まるまで測る
     → 止める指令から減速が始まるまでの遅れ・減速・止まるまでの距離（安全ガードの approach_latency_s・brake_decel）
  3. 曲がる: 壁まで 1.8〜3.0m に置く。左に曲がる回は、車を右の端のマーカーに向ける。右に曲がる回は左の端のマーカーに向ける。
     ハンドルを決まった量切って前に走ると、マーカーは画面の、曲がる側と逆の端へ流れ、曲がる側から次のマーカーが入ってくる。
     どのマーカーも見えなくなったら止まる（C270 は左右の画角が約 45° なので、1 枚だけでは向きが 25〜30° 変わる間しか
     測れない。3 枚を並べると 60〜70° 変わる間を測れる）。見えたマーカーをまとめて 1 つの円に当てはめる
  4. 最後に robot.yaml・nav2_params.yaml に書くおすすめの値と、シミュレーターとの比べ、
     測るときと運行のずれ（Nav2 の速さ・安全ガードの止まる距離・自動補正・/odom）が出る
  聞きながら測るときは、s + Enter でその回を飛ばす、q + Enter で終わる

安全ガードと同じ決まりで測る（2026-12-18 から）:
  - 測るときも、cmd_vel はラズパイの安全ガードを通る（運行と同じ）。ガードが途中で減速させると、決まったスロットルの
    速さではなくなるので、まっすぐ・ブレーキの回は、ガードが減速を始める距離を同じ式（agv_main.safety.guard_distances）で
    出して、その手前（guard_margin + 速さ × guard_lookahead_s）で止める。距離の基準のちがいは marker_guard.py の先頭
  - 式に入れる速さは、マーカーで測った近づく速さ（ガードが LiDAR で測るのと同じ見方）。値はラズパイが agv/safety に
    載せる今の値（Web の設定で変わっていればその値）。届かなければ robot.yaml の safety
  - それでもガードが減速・停止させたら、その回はそこで止め、データはそのまま残して使う。どの距離・速さだったかを結果に出す

モーターを守るために:
  - speed_model.min_throttle（0.087）より弱いスロットルでは走らせない（ラズパイも下限より弱くしない）
  - スロットルを出しているのに stall_s 秒（1 秒）動かなければ、すぐ止める
  - 1 回に走るのは最長 max_s 秒。max_throttle より強いスロットルでは走らせない。ラズパイの安全ガードはいつでも効く。
    Ctrl+C でも必ず止まる
"""
from __future__ import annotations

import json
import math
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import rclpy
from geometry_msgs.msg import Twist
from rclpy.executors import SingleThreadedExecutor
from rclpy.node import Node
from rclpy.utilities import remove_ros_args
from sensor_msgs.msg import CompressedImage, Image
from std_msgs.msg import String

from agv_main.drive_model import SpeedModel
from agv_main.ros_utils import LATCHED, SENSOR, declare_tree

from .aruco_core import ArucoLocalizer, MarkerDef
from .marker_fit import PoseSample, brake_still, is_stalled, stall_samples
from .marker_guard import (GUARD_DEFAULTS, approach_speed, expected_speed, guard_hit_before, guard_params, image_lag, plan_text,
                           run_plan, start_problem, UNKNOWN_SPEED)
from .marker_report import STALL, RunResult, analyze, report_dir, report_lines, save_run, speed_evidence

OUT_DIR = "/workspace/ros2_ws/marker_runs"
DEFAULTS = {
    "vehicle": {"wheelbase": 0.257, "max_steer_deg": 25.0, "max_steer_rate": 1.5, "length": 0.45},
    "speed_model": {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": 0.087},
    # 安全ガードの止まる・減速を始める距離の計算に使う値（ラズパイから届かないとき。2026-12-18 から）
    "safety": {k: v for k, v in GUARD_DEFAULTS.items() if k != "half_length"},
    "autocal": {"scale_min": 0.3, "scale_max": 4.0},     # まとめの「測るときと運行のずれ」に使う
    "camera_mount": {"x": 0.215, "y": -0.02, "z": 0.05, "pitch_deg": 0.0, "yaw_deg": 0.0},
    "aruco_dict": "DICT_4X4_50",
    "marker_size": 0.25,
    "min_size_px": 60.0,
    "calib_file": "",
    "image_transport": "compressed",
    "marker_check": {
        "marker_id": 0,                 # 基準のマーカー（まっすぐ・ブレーキの回はこれだけを使う）
        # 曲がる回は、壁に並べて貼った何枚かをまとめて使う（2026-12-18 から）。marker_offsets = 基準のマーカーから
        # 壁に沿って左へ [m]（壁に向かって見たとき。中心どうし）。今の並びは 壁に向かって左から 2・0・1 番、中心どうし 1 m
        "marker_ids": [0, 1, 2],
        "marker_offsets": [0.0, -1.0, 1.0],
        "marker_z": 0.175,              # マーカーの中心の床からの高さ [m]（下辺 0.05 + 一辺の半分 0.125）
        "max_distance": 3.5,            # これより遠いマーカーは使わない [m]
        "throttles": [0.10, 0.13, 0.16],   # まっすぐで測るスロットル（min_throttle より弱いものは飛ばす）
        "steers": [1.0, -1.0, 0.6],     # 曲がる回のハンドル（左が +。1.0 = いっぱい）
        "turn_throttle": 0.10,          # 曲がる回のスロットル
        "max_throttle": 0.20,           # これより強いスロットルでは走らせない（測る場所の広さに合わせる）
        # まっすぐ・ブレーキの回は、安全ガードが減速を始める距離（同じ式。marker_guard.py）の手前で止める（2026-12-18 から。
        #   それまでは決まった 1.7m で止めていたが、実機が 1 m/s で走るとガードの減速 約 1.8m に入った）
        "guard_margin": 0.10,           # 減速を始める距離より、さらにこれだけ手前で止める [m]（向きのずれ・距離のぶれの分）
        "guard_lookahead_s": 0.3,       # 画像が来る間（0.2 秒）と止める指令が届くまでに進む分も見ておく [s]
        "stop_min": 1.0,                # どんなに遅くても、マーカーまでこれより近くでは止める [m]
        "min_start": 2.7,               # まっすぐ・ブレーキの回は、マーカーまでこれより遠くから走り出す [m]
                                        #   （速いときは look が、止める所から逆算して、もっと遠くを求める）
        "measure_s": 0.8,               # 加速が終わってから止める所まで、これだけの秒数を走れるように置く [s]
        "turn_min_start": 1.8,          # 曲がる回は、マーカーまでこれより遠くから走り出す [m]
        "max_s": 6.0,                   # 1 回の最長の走る時間 [s]
        "accel_s": 0.7,                 # 走り出しのこの秒数は加速中なので、速さの計算に使わない
        "steer_settle_s": 0.3,          # 曲がる回は、走り出す前にハンドルを切り、切り終わるまで（左いっぱい→右いっぱいで
                                        #   2 ÷ vehicle.max_steer_rate 秒）に加えて、この秒数待つ
        "stall_s": 1.0,                 # スロットルを出してこの秒数動かなければ止める
        "stall_move": 0.03,             # 「動いた」とみなす距離 [m]（1 秒の前半と後半の、平均の位置の差）
        "lost_s": 0.6,                  # マーカーがこの秒数見えなければ止める
        # 画像が遅れて届くと、写った位置は過去の位置（2026-12-18、Wi-Fi で 2 秒遅れ、壁の 10cm 手前まで走った）。
        # まっすぐ・ブレーキの回は、近づく速さ × 遅れの分だけ進んだ所を今の位置とみなして止める所と比べる
        "max_lag_s": 0.5,               # 画像の遅れがこの秒数を超えたら止める（見積もりのずれが大きくなるため）
        "ready_wait_s": 4.0,            # 1 回だけ測るとき、起動してから車両・マーカーが見えるまで待つ秒数
        # ブレーキの回（2026-12-18 から）
        "brake_throttles": [0.10],      # 聞きながら測るときのスロットル
        "brake_record_s": 3.0,          # 止める指令のあと、最長この秒数だけ記録を続ける
        "brake_still_s": 0.8,           # この秒数動かなければ（stall_move）止まったとみなす（画像が 4 枚以上入る長さ。marker_fit.brake_still）
        "brake_min_decel": 0.5,         # ブレーキが思ったより効かなくても（この減速 [m/s²]・この遅れ [s]）、壁まで
        "brake_max_latency_s": 0.5,     # stop_distance が残る所で止める指令を送る
        "out_dir": OUT_DIR,             # 測った回を残すフォルダ（この下に日付のフォルダを作る）
        # 今の nav2_params.yaml の値（おすすめの値を出すのに使う）
        "nav2_desired_linear_vel": 0.40,
        "nav2_min_approach_linear_velocity": 0.12,
        "nav2_regulated_linear_scaling_min_speed": 0.15,
    },
}
IDLE_OK = ("CLEAR", "NO_COMMAND")   # 走り出してよい安全ガードの状態（NO_COMMAND = 指令待ち）


def _share(pkg: str, *parts) -> str:
    try:
        from ament_index_python.packages import get_package_share_directory
        return str(Path(get_package_share_directory(pkg), *parts))
    except Exception:
        return ""


def _side(sign: float) -> str:
    return "左" if sign > 0 else "右"


class MarkerCheck(Node):
    def __init__(self):
        super().__init__("marker_check")
        self.cfg = declare_tree(self, DEFAULTS)
        mc = self.cfg["marker_check"]
        self.mid = int(mc["marker_id"])
        self.offsets = {int(i): float(o) for i, o in zip(mc["marker_ids"], mc["marker_offsets"])}
        if len(mc["marker_ids"]) != len(mc["marker_offsets"]):
            raise ValueError("marker_check.marker_ids と marker_offsets の数がちがう")
        self.offsets.setdefault(self.mid, 0.0)
        if self.offsets[self.mid] != 0.0:
            raise ValueError("基準のマーカー（marker_check.marker_id）の marker_offsets は 0 にする")
        vision = {"aruco_dict": self.cfg["aruco_dict"], "marker_size": self.cfg["marker_size"],
                  "max_marker_distance": float(mc["max_distance"]), "min_size_px": self.cfg["min_size_px"]}
        calib = str(self.cfg["calib_file"]) or _share("agv_main", "config", "camera_calib.yaml")
        # 基準のマーカーを原点に置き、表を +x に向ける（車はマーカーの前 = x がプラスの側にいる。壁に向かって左は -y）。
        # 大きさ・高さはどれも同じ
        markers = {i: MarkerDef(i, "wall", 0.0, -o, float(mc["marker_z"]), 0.0) for i, o in self.offsets.items()}
        self.loc = ArucoLocalizer(vision, self.cfg["camera_mount"], calib, markers)
        self.pub = self.create_publisher(Twist, "cmd_vel", 10)
        if str(self.cfg["image_transport"]) == "raw":
            self.create_subscription(Image, "camera/image_raw", self._on_raw, SENSOR)
        else:
            self.create_subscription(CompressedImage, "camera/image_raw/compressed", self._on_compressed, SENSOR)
        self.create_subscription(String, "agv/safety", self._on_safety, LATCHED)
        self.create_subscription(String, "agv/robot_info", self._on_info, 5)
        self.lock = threading.Lock()
        self.seen_at = 0.0                      # マーカーが最後に見えた時刻（この PC の時計）
        self.front: PoseSample | None = None    # カメラから見たマーカー（車体の向きで、x が前・y が左）
        self.rec_front: list[PoseSample] | None = None   # 走っている間だけ記録する
        # 並べたマーカー（offsets）ごとの、最後に見えた時刻と位置。曲がる回で使う（2026-12-18 から）
        self.seen_by_id: dict[int, float] = {}
        self.front_by_id: dict[int, PoseSample] = {}
        self.rec_obs: list[PoseSample] | None = None     # 走っている間に写ったマーカー全部（id 付き）
        self.rec_frames: list[PoseSample] | None = None  # どれかのマーカーが写った画像ごとの時刻（画像の遅れに使う）
        self.rec_frames_recv: list[float] | None = None
        self.rec_drive: list[tuple[float, float]] | None = None   # ラズパイが実際に出した (スロットル, ハンドル)
        # ラズパイの robot_info の "drive"（送った ‰ と ESC のパルス幅。1 秒に 1 回）。走っている間だけ。2026-12-18 から
        self.rec_out: list[dict] | None = None
        self.last_out: list[dict] = []          # 最後に走った回の rec_out
        # 2026-12-18 から: 画像を受け取った時刻（この PC の時計。ブレーキの回で、止める指令の時刻を画像の時計に直す）と、
        # 安全ガードの状態の移り変わり [時刻, 状態, 理由, 前の物まで mm, LiDAR の近づく速さ]。走っている間だけ
        self.rec_recv: list[float] | None = None
        self.rec_safety: list[list] | None = None
        self.guard_live: dict | None = None     # ラズパイの安全ガードが今使っている値（agv/safety の "guard"）
        # 安全ガードが判断に使ったスロットル（ラズパイの換算の出口。min_throttle の前・自動補正の後。agv/safety の "thrIn"）。
        # 走っている間だけ。止める所の計算に使う（2026-12-18 から）
        self.thr_in = 0.0
        self.speed_model = SpeedModel(self.cfg["speed_model"])
        self.safety = ""
        self.safety_reason = ""
        self.info: dict | None = None           # ラズパイの robot_info（ESP32・電池・自動補正）
        self.frames = 0                         # 届いた画像の数（同じ画像は 1 回と数える）
        self.last_stamp = 0.0                   # 最後に使った画像の、撮った時刻

    # ---- 受け取り ----
    def _on_compressed(self, msg: CompressedImage) -> None:
        frame = cv2.imdecode(np.frombuffer(bytes(msg.data), np.uint8), cv2.IMREAD_COLOR)
        if frame is not None:
            self._process(frame, msg.header)

    def _on_raw(self, msg: Image) -> None:
        enc = msg.encoding.lower()
        if enc not in ("bgr8", "rgb8"):
            return
        step = msg.step or msg.width * 3                 # 1 行のバイト数（行の終わりに詰め物があることがある）
        try:
            frame = np.frombuffer(bytes(msg.data), np.uint8).reshape(msg.height, step)[:, :msg.width * 3]
        except ValueError:
            return
        frame = frame.reshape(msg.height, msg.width, 3)
        self._process(np.ascontiguousarray(frame if enc == "bgr8" else frame[:, :, ::-1]), msg.header)

    def _process(self, frame: np.ndarray, header) -> None:
        stamp = header.stamp.sec + header.stamp.nanosec * 1e-9
        # 同じ画像が 2 回以上届くことがある（2026-12-18 の記録。撮った時刻がまったく同じ）。同じ画像は 1 回だけ使う
        if stamp > 0 and stamp == self.last_stamp:
            return
        self.last_stamp = stamp
        self.frames += 1
        t = stamp if stamp > 0 else time.time()
        seen = []
        for obs in self.loc.detect(frame):
            if obs.id not in self.offsets or obs.range_h is None or obs.bearing is None:
                continue
            seen.append(PoseSample(t, obs.range_h * math.cos(obs.bearing), obs.range_h * math.sin(obs.bearing), obs.id))
        if not seen:
            return
        now = time.time()
        with self.lock:
            for p in seen:
                self.seen_by_id[p.id] = now
                self.front_by_id[p.id] = p
                if self.rec_obs is not None:
                    self.rec_obs.append(p)
                if p.id == self.mid:
                    self.seen_at = now
                    self.front = PoseSample(p.t, p.x, p.y)
                    if self.rec_front is not None:
                        self.rec_front.append(self.front)
                        if self.rec_recv is not None:
                            self.rec_recv.append(now)
            if self.rec_frames is not None:
                self.rec_frames.append(PoseSample(t, 0.0, 0.0))
                self.rec_frames_recv.append(now)

    def _on_safety(self, m: String) -> None:
        try:
            d = json.loads(m.data)
        except ValueError:
            return
        self.safety = str(d.get("state", ""))
        self.safety_reason = str(d.get("reason", ""))
        if isinstance(d.get("guard"), dict):
            self.guard_live = d["guard"]
        with self.lock:
            if self.rec_safety is not None and d.get("thrIn") is not None:
                self.thr_in = max(self.thr_in, abs(float(d["thrIn"])))
            if self.rec_drive is not None and abs(float(d.get("throttle", 0.0))) > 0.0:
                self.rec_drive.append((float(d.get("throttle", 0.0)), float(d.get("steer", 0.0))))
            if self.rec_safety is not None:
                # [受け取った時刻, 状態, 理由, 前の物まで mm, LiDAR の近づく速さ, ラズパイが出したスロットル]
                self.rec_safety.append([time.time(), self.safety, self.safety_reason, d.get("front_mm"), d.get("approach_mps"),
                                        d.get("throttle"), d.get("thrIn")])

    def _on_info(self, m: String) -> None:
        try:
            self.info = json.loads(m.data)
        except ValueError:
            return
        out = self.info.get("drive") if isinstance(self.info, dict) else None
        with self.lock:
            if self.rec_out is not None and isinstance(out, dict):
                self.rec_out.append(dict(out, t=round(time.time(), 3)))   # 受け取った時刻（区間に分けるのに使う）

    # ---- 様子 ----
    def visible(self) -> bool:
        return time.time() - self.seen_at < float(self.cfg["marker_check"]["lost_s"])

    def marker(self) -> PoseSample | None:
        return self.front if self.visible() else None

    def seen_now(self) -> dict[int, PoseSample]:
        """並べたマーカーのうち、今見えているもの（番号 → カメラから見た位置）"""
        lost = float(self.cfg["marker_check"]["lost_s"])
        now = time.time()
        with self.lock:
            return {i: self.front_by_id[i] for i, at in self.seen_by_id.items() if now - at < lost}

    def turn_side_problem(self, steer: float) -> str | None:
        """曲がる回を、今の向きから走り出せない理由（無ければ None）。曲がると、写ったマーカーは画面の、曲がる側と逆の
        端へ流れて出ていく。曲がる側の端のマーカー（左に曲がるなら、いちばん左の番号）が画面の真ん中より曲がる側に
        残っているか、まだ画面の外（曲がる側）にあれば、マーカーが順に画面に入ってきて、長く測れる"""
        seen = self.seen_now()
        if not seen:
            return "マーカーが見えない"
        sign = 1.0 if steer > 0 else -1.0
        end = max(self.offsets, key=lambda i: sign * self.offsets[i])
        near = max(seen, key=lambda i: sign * self.offsets[i])      # 見えている中で、いちばん曲がる側のマーカー
        if near != end:
            return None                                             # 曲がる側に、まだ画面に入っていないマーカーがある
        b = math.degrees(math.atan2(seen[end].y, seen[end].x))
        if b * sign >= 5.0:
            return None
        return (f"{_side(steer)}の端の {end} 番が、画面の真ん中より{_side(steer)}に映るように、車を{_side(-steer)}に向ける"
                f"（今 {end} 番は {b:+.0f}°。左が +。{_side(-steer)}の端の {max(self.offsets, key=lambda i: -sign * self.offsets[i])} 番"
                "に車を向けると、いちばん長く測れる）")

    def wait_ready(self, timeout: float) -> None:
        """起動したばかりは、車両・画像・マーカーがまだ届いていない。届くか timeout 秒たつまで待つ"""
        t0 = time.time()
        while time.time() - t0 < timeout:
            if self.info is not None and self.safety and self.seen_now() and self.count_subscribers("cmd_vel") > 0:
                return
            time.sleep(0.1)

    def status_lines(self) -> list[str]:
        f = self.marker()
        if f is not None:
            mark = f"{math.hypot(f.x, f.y):.2f}m・向きのずれ {math.degrees(math.atan2(f.y, f.x)):+.1f}°（左が +）"
        else:
            mark = "見えない" + ("（画像が届いていない）" if self.frames == 0 else "")
        others = self.seen_now()
        if len(self.offsets) > 1:
            mark = f"{self.mid} 番 {mark}" + "".join(
                f" / {i} 番 " + (f"{math.hypot(others[i].x, others[i].y):.2f}m・{math.degrees(math.atan2(others[i].y, others[i].x)):+.1f}°"
                                if i in others else "見えない")
                for i in sorted(self.offsets) if i != self.mid)
        info = self.info or {}
        ac = info.get("autocal") or {}
        if not info:
            auto = "分からない"
        elif "applied" not in ac:
            auto = "分からない（ラズパイのコードが古い）"
        else:
            auto = "使っている" if ac["applied"] else "止めてある"
        batt = f"{info['battery']}%（{info['vbat']} V）" if "battery" in info else "分からない"
        return [f"マーカー: {mark}",
                f"安全ガード: {self.safety or '届かない'}{'（' + self.safety_reason + '）' if self.safety_reason else ''}"
                f" / ESP32: {'つながっている' if info.get('esp32') else 'つながっていない' if info else '分からない'}"
                f" / 電池: {batt} / 走りながらの自動補正: {auto}"]

    def warnings(self) -> list[str]:
        ac = (self.info or {}).get("autocal") or {}
        if ac.get("applied", True):
            return ["ラズパイの走りながらの自動補正が止まっていない（または分からない）。走っている途中でスロットルが変わると"
                    "正確に測れない。ラズパイで bash edge_ai/scripts/start_robot.sh measure"]
        return []

    # ---- 安全ガードと同じ式で、止める所を決める（2026-12-18 から）----
    def guard_p(self) -> tuple[dict, str]:
        """安全ガードの値と、どこからの値か。ラズパイが今使っている値が届いていればそれ"""
        p = guard_params(self.cfg["safety"], float(self.cfg["vehicle"]["length"]), self.guard_live)
        return p, ("ラズパイの安全ガードが今使っている値" if self.guard_live else "robot.yaml の値（ラズパイから届かない）")

    def pi_throttle(self, thr: float) -> float:
        """スロットル thr の指令の速さを、ラズパイが出すスロットル（min_speed への引き上げ・min_throttle を含む。
        安全ガードはこの値で speed_gain の分を足す）"""
        return max(self.speed_model.speed_to_thr(self.speed_for(thr)), float(self.cfg["speed_model"]["min_throttle"]))

    def plan(self, kind: str, thr: float) -> tuple[float, float, object, str]:
        """走る前の見積もり: (止める所, 走り出しに要る所, 計算の中身, 速さがどこからか)。どちらもカメラからマーカーまで"""
        p, _ = self.guard_p()
        pthr = self.pi_throttle(thr)
        ev, day = speed_evidence(self.out_dir().parent)    # いちばん新しい日の実機の記録（前の日でもよい）
        v, src = expected_speed(max(0.0, self.speed_model.thr_to_speed(pthr)), pthr, ev, day,
                                model_at=lambda t: max(0.0, self.speed_model.thr_to_speed(t)))
        x, need, plan = run_plan(p, kind, pthr, v, float(self.cfg["camera_mount"]["x"]), self.cfg["marker_check"])
        return x, need, plan, src

    def problems(self, kind: str, steer: float = 0.0, thr: float | None = None) -> list[str]:
        """走り出せない理由（無ければ空）。まっすぐ・ブレーキは thr（スロットル）から止める所を見積もる"""
        mc = self.cfg["marker_check"]
        out = []
        if self.info is None:
            out.append("車両の情報（agv/robot_info）が届かない。ラズパイの start_robot.sh・Zenoh を確かめる")
        elif not self.info.get("esp32"):
            out.append("ESP32 とつながっていない")
        if not self.safety:
            out.append("安全ガードの状態（agv/safety）が届かない")
        elif self.safety not in IDLE_OK:
            out.append(f"安全ガードが {self.safety}（{self.safety_reason}）")
        if self.count_subscribers("cmd_vel") == 0:
            out.append("車両が速さの指令（cmd_vel）を受けていない。ラズパイ・Zenoh を確かめる")
        if self.count_publishers("cmd_vel") > 1:
            out.append("ほかにも cmd_vel を出しているものがある。run_pc1.sh・Web の手動操縦・drive_window を止める")
        if kind == "turn":
            seen = self.seen_now()
            if not seen:
                out.append("マーカーが見えない")
                return out
            near = min(p.x for p in seen.values())
            if near < float(mc["turn_min_start"]):
                out.append(f"マーカーまで {near:.2f}m。{float(mc['turn_min_start']):.1f}m 以上離す")
            p = self.turn_side_problem(steer)
            if p:
                out.append(p)
            return out
        f = self.marker()
        if f is None:
            out.append(f"マーカー（{self.mid} 番）が見えない")
            return out
        b = math.degrees(math.atan2(f.y, f.x))
        if kind in ("straight", "brake"):
            ac = (self.info or {}).get("autocal") or {}
            if ac.get("applied", True):
                out.append("ラズパイの走りながらの自動補正が使われている（または分からない）。安全ガードが見るスロットルと速さが"
                           "走っている途中で変わるので、測れない。ラズパイで bash edge_ai/scripts/start_robot.sh measure で起動し直し、"
                           "look の「走りながらの自動補正: 止めてある」を確かめる")
            x, need, plan, src = self.plan(kind, float(mc["throttles"][0]) if thr is None else thr)
            p = start_problem(f.x, x, need, plan, src, float(mc["max_distance"]), mc, float(self.cfg["marker_size"]))
            if p:
                out.append(p)
            if abs(b) > 15.0:
                out.append(f"向きのずれ {b:+.0f}°。マーカーにまっすぐ向ける（15° 以内）")
        return out

    # ---- 走らせる ----
    def speed_for(self, thr: float) -> float:
        """ラズパイでスロットル thr になる指令の速さ（robot.yaml の換算の逆）"""
        sm = self.cfg["speed_model"]
        return float(sm["gain_mps"]) * (thr - float(sm["deadband"]))

    def omega_for(self, v: float, steer: float) -> float:
        """ラズパイでハンドル steer になる指令の回る速さ（drive_model の CmdVelConverter の逆）"""
        veh = self.cfg["vehicle"]
        return v * math.tan(steer * math.radians(float(veh["max_steer_deg"]))) / float(veh["wheelbase"])

    def send(self, v: float, w: float) -> None:
        t = Twist()
        t.linear.x, t.angular.z = float(v), float(w)
        self.pub.publish(t)

    def stop(self) -> None:
        for _ in range(5):
            self.send(0.0, 0.0)
            time.sleep(0.02)

    def run(self, thr: float, steer: float, kind: str) -> dict:
        """1 回走る。samples（位置の記録）・recv（受け取った時刻）・drive（ラズパイが出した (スロットル, ハンドル)）・
        why（止めた理由）・guard（止める所の計算と安全ガードの状態）・stop_sent（ブレーキの回: 止める指令の時刻）"""
        mc = self.cfg["marker_check"]
        straight = kind in ("straight", "brake")
        v = self.speed_for(thr)
        w = self.omega_for(v, steer)
        p, src = self.guard_p()
        cam_x = float(self.cfg["camera_mount"]["x"])
        pthr0 = self.pi_throttle(thr)
        why = "時間切れ"
        log: list[list[float]] = []     # [この PC の時刻, マーカーまで, 近づく速さ, スロットル, 止まる距離, 減速を始める距離, 止める所, 画像の遅れ（2026-12-18 から）]
        stop_x = None
        stop_sent = None
        n_seen = 0
        appr, lag = 0.0, 0.0
        try:
            if not straight:   # 止まったままハンドルだけ切る（CmdVelConverter: 0.5 rad/s でいっぱい）
                rate = float(self.cfg["vehicle"]["max_steer_rate"])
                settle = (2.0 / rate if rate > 0 else 0.0) + float(mc["steer_settle_s"])
                t0 = time.time()
                while time.time() - t0 < settle:
                    self.send(0.0, 0.5 * steer)
                    time.sleep(0.05)
            with self.lock:
                self.rec_front, self.rec_drive, self.rec_out, self.rec_recv, self.rec_safety = [], [], [], [], []
                self.rec_obs, self.rec_frames, self.rec_frames_recv = [], [], []
                self.thr_in = 0.0
                # 走る前の状態（ふつう NO_COMMAND = 指令待ち）は、走っている間のものではない。Wi-Fi で agv/safety が届かないと
                # 古い NO_COMMAND が残り、走り出してすぐ止めてしまう（2026-12-18）。走っている間に届いた状態だけを見る
                self.safety, self.safety_reason = "", ""
            t0 = time.time()
            while time.time() - t0 < float(mc["max_s"]):
                self.send(v, w)
                time.sleep(0.05)
                with self.lock:
                    rec = list(self.rec_front)
                    recv = list(self.rec_recv)
                    front = self.front
                    sent = self.rec_drive[-1][0] if self.rec_drive else 0.0
                    obs = list(self.rec_obs)
                    frames, frames_recv = list(self.rec_frames), list(self.rec_frames_recv)
                if straight and not self.visible():
                    why = "マーカーが見えなくなった"
                    break
                if not straight:
                    if not self.seen_now():
                        why = "マーカーがどれも見えなくなった"
                        break
                    rec = stall_samples(obs)      # 動いたかどうかは、いちばん長く写っているマーカー 1 枚で見る
                lag = image_lag(rec if straight else frames, recv if straight else frames_recv, time.time())
                if lag > float(mc["max_lag_s"]):
                    why = f"画像が {lag:.2f} 秒遅れて届いた（上限 {float(mc['max_lag_s']):.2f} 秒。Wi-Fi で画像がたまっている）"
                    break
                if straight and stop_x is not None and front is not None:
                    x_now = front.x - appr * lag       # 遅れの間に進んだ分を引いた、今の位置の見積もり
                    if x_now <= stop_x:
                        why = (f"マーカーまで {x_now:.2f}m（画像では {front.x:.2f}m・{lag:.2f} 秒遅れ）で止めた"
                               f"（安全ガードが減速を始める手前。{plan.text()}）")
                        break
                if straight and front is not None and len(rec) != n_seen:
                    # 新しい画像ごとに、安全ガードと同じ式で止める所を出し直す（近づく速さはマーカーで測った値）
                    n_seen = len(rec)
                    appr = approach_speed(rec, float(p["approach_window_s"]))
                    # 安全ガードが見るスロットルは、ラズパイの換算の値（thrIn）。届いていれば、自分の見積もりと大きいほう
                    stop_x, _, plan = run_plan(p, kind, max(pthr0, abs(sent), self.thr_in), appr, cam_x, mc)
                    log.append([round(time.time(), 3), round(front.x, 3), round(appr, 3), round(plan.throttle, 3),
                                round(plan.stop_d, 3), round(plan.slow_d, 3), round(stop_x, 3), round(lag, 3)])
                    if front.x <= stop_x:
                        why = f"マーカーまで {front.x:.2f}m で止めた（安全ガードが減速を始める手前。{plan.text()}）"
                        break
                if time.time() - t0 > float(mc["accel_s"]) and self.safety not in ("", "CLEAR"):
                    why = f"安全ガードが {self.safety} になった（{self.safety_reason}）"
                    break
                if is_stalled(rec, float(mc["stall_s"]), float(mc["stall_move"])):
                    why = STALL
                    break
            if kind == "brake" and why != STALL and self.visible():
                stop_sent = time.time()
                why += "。" + self._brake_record(mc)
        finally:
            self.stop()
        with self.lock:
            rec = self.rec_front or []
            out = {"samples": [[s.t, s.x, s.y] for s in rec], "recv": [round(t, 4) for t in (self.rec_recv or [])],
                   "drive": [list(d) for d in (self.rec_drive or [])], "why": why,
                   "obs": [[s.t, s.x, s.y, s.id] for s in (self.rec_obs or [])],
                   "offsets": {str(i): o for i, o in self.offsets.items()}}
            safety_log = [[round(e[0], 3)] + list(e[1:]) for e in (self.rec_safety or [])]
            self.last_out = self.rec_out or []
            self.rec_front = self.rec_drive = self.rec_out = self.rec_recv = self.rec_safety = None
            self.rec_obs = self.rec_frames = self.rec_frames_recv = None
        hit, hit_how = guard_hit_before(safety_log, stop_sent)
        out["guard"] = {"source": src, "params": p, "margin": float(mc["guard_margin"]),
                        "lookahead_s": float(mc["guard_lookahead_s"]), "stop_x": stop_x, "plan": log,
                        "safety_log": safety_log, "hit": hit, "hit_method": hit_how}
        if stop_sent is not None:
            out["stop_sent"] = round(stop_sent, 4)
        return out

    def _brake_record(self, mc) -> str:
        """止める指令を送り続けながら、車が止まるまで（brake_still_s 秒動かない）記録を続ける。止めた理由を返す"""
        with self.lock:
            n0 = len(self.rec_front or [])
        t1 = time.time()
        while time.time() - t1 < float(mc["brake_record_s"]):
            self.send(0.0, 0.0)
            time.sleep(0.05)
            with self.lock:
                post = list((self.rec_front or [])[n0:])
            if not self.visible():
                return "止める指令のあと、止まる前にマーカーが見えなくなった"
            if brake_still(post, float(mc["brake_still_s"]), float(mc["stall_move"])):
                return f"止める指令のあと、止まるまで記録した（{time.time() - t1:.1f} 秒）"
        return f"止める指令のあと {float(mc['brake_record_s']):.0f} 秒たっても止まりきらなかった"

    def run_cfg(self) -> dict:
        """記録に残す、測ったときの設定（あとから計算し直すのに要るもの）"""
        mc = self.cfg["marker_check"]
        p, src = self.guard_p()
        return {"speed_model": dict(self.cfg["speed_model"]), "vehicle": dict(self.cfg["vehicle"]),
                "camera_xy": list(self.loc.camera_xy), "accel_s": float(mc["accel_s"]),
                "safety": p, "guard_source": src, "autocal": dict(self.cfg["autocal"]),
                "brake_still_s": float(mc["brake_still_s"]), "stall_move": float(mc["stall_move"]),
                **{k: float(mc[k]) for k in ("nav2_desired_linear_vel", "nav2_min_approach_linear_velocity",
                                             "nav2_regulated_linear_scaling_min_speed")}}

    def measure(self, kind: str, thr: float, steer: float) -> tuple[RunResult, Path]:
        """1 回走って、記録をファイルに残し、本当の速さ・曲がり方・ブレーキを出す。安全ガードが途中で減速・停止させても、
        記録はそのまま残す（なぜそうなったかは、まとめで数字で見せる）"""
        start = self.marker()
        got = self.run(thr, steer, kind)
        info = self.info or {}
        run = {"kind": kind, "throttle": thr, "steer": steer, "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
               "start": None if start is None else [start.x, start.y], "vbat": info.get("vbat"),
               "autocal": info.get("autocal"), **got, "output": list(self.last_out), "cfg": self.run_cfg()}
        return analyze(run), save_run(self.out_dir(), run)

    def out_dir(self) -> Path:
        base = Path(str(self.cfg["marker_check"]["out_dir"]) or OUT_DIR)
        if not base.parent.exists():          # コンテナの外で動かしたとき
            base = Path.cwd() / "marker_runs"
        return base / time.strftime("%Y%m%d")


def _latest_dir() -> Path | None:
    days = sorted(p for p in Path(OUT_DIR).glob("[0-9]" * 8) if p.is_dir())
    return days[-1] if days else None


def _init(args) -> None:
    """Ctrl+C（timeout の SIGINT も）で、rclpy より先に Python が止まるようにする。止める指令を送ってから終わるため"""
    try:
        from rclpy.signals import SignalHandlerOptions
        rclpy.init(args=args, signal_handler_options=SignalHandlerOptions.NO)
    except (ImportError, TypeError):
        rclpy.init(args=args)


def main(args=None):
    argv = list(sys.argv if args is None else args)
    words = remove_ros_args(argv)[1:]
    cmd = words[0] if words else ""
    if cmd == "report":                     # ROS は使わない
        d = Path(words[1]) if len(words) > 1 else _latest_dir()
        print("\n".join(report_dir(d)) if d else f"{OUT_DIR} に測った回がない")
        return
    if cmd not in ("", "look", "straight", "turn", "brake"):
        print("使い方: marker_check [look | straight スロットル | turn ハンドル [スロットル] | brake スロットル | report [フォルダ]]")
        sys.exit(1)
    _init(argv)
    node = MarkerCheck()
    executor = SingleThreadedExecutor()
    executor.add_node(node)
    spin = threading.Thread(target=executor.spin, daemon=True)
    spin.start()
    code = 0
    try:
        if cmd == "":
            _interactive(node)
        else:
            code = _once(node, cmd, [float(w) for w in words[1:]])
    except KeyboardInterrupt:
        print("\n止めた")
        code = 130
    finally:
        node.stop()
        executor.shutdown()            # 受け取りを止めてから片付ける（spin の途中で片付けると落ちる）
        spin.join(timeout=2.0)
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()
    sys.exit(code)


def _once(node: MarkerCheck, cmd: str, nums: list[float]) -> int:
    """1 回だけ測る（または様子を見る）。終わりの値: 0 測れた / 1 測れなかった / 2 走らなかった / 3 動かなかった。
    brake は、ブレーキの値に使える回が測れたときだけ 0（止まりきらない・当てはめが範囲の端・ガードが先に減速した なら 1）"""
    mc, sm = node.cfg["marker_check"], node.cfg["speed_model"]
    floor_thr, max_thr = float(sm["min_throttle"]), float(mc["max_throttle"])
    node.wait_ready(float(mc["ready_wait_s"]))
    print("\n".join(node.status_lines()))
    if cmd == "look":
        print(f"今の robot.yaml: gain_mps {sm['gain_mps']}  deadband {sm['deadband']}  "
              f"max_steer_deg {node.cfg['vehicle']['max_steer_deg']}  いちばん弱いスロットル {floor_thr}")
        look_thr = max(floor_thr, float(mc["throttles"][0]))
        for kind, steer, label in (("straight", 0.0, "まっすぐの回"), ("brake", 0.0, "ブレーキの回"),
                                   ("turn", 1.0, "左に曲がる回"), ("turn", -1.0, "右に曲がる回")):
            p = node.problems(kind, steer, look_thr)
            print(f"{label}: " + ("走れる" if not p else "走れない（" + "。".join(p) + "）"))
        x, need, plan, src = node.plan("straight", look_thr)
        _, gsrc = node.guard_p()
        print(f"止める所（まっすぐ・スロットル {look_thr:.3f}。{gsrc}）: " + plan_text(x, need, plan, src))
        x, need, plan, src = node.plan("brake", look_thr)
        print(f"止める所（ブレーキ・スロットル {look_thr:.3f}）: " + plan_text(x, need, plan, src))
        if src == UNKNOWN_SPEED:
            print("注意: 実機の速さの記録が無いので、速さは robot.yaml の換算で見積もった。実機が速いと、この走り出しの距離では"
                  "近すぎて、安全ガードが減速を始める前に測りきれない。最初の 1 回は、できるだけ遠く（マーカーが使える "
                  f"{float(mc['max_distance']):.1f}m の近く）から走らせる")
        for w in node.warnings():
            print("注意: " + w)
        return 0

    if not nums:
        print("スロットル（straight・brake）・ハンドル（turn）を書く")
        return 2
    if cmd in ("straight", "brake"):
        kind, thr, steer = cmd, nums[0], 0.0
    else:
        kind, steer = "turn", max(-1.0, min(1.0, nums[0]))
        thr = nums[1] if len(nums) > 1 else float(mc["turn_throttle"])
        if steer == 0.0:
            print("ハンドルが 0。まっすぐは straight で測る")
            return 2
    if thr < floor_thr:
        if kind != "turn":
            print(f"走らなかった: スロットル {thr:.3f} は、いちばん弱いスロットル {floor_thr} より弱い")
            return 2
        print(f"スロットル {thr:.3f} がいちばん弱いスロットルより弱いので {floor_thr} で走る")
        thr = floor_thr
    if thr > max_thr:
        print(f"走らなかった: スロットル {thr:.3f} は marker_check.max_throttle {max_thr} より強い")
        return 2
    probs = node.problems(kind, steer, thr)
    if probs:
        print("走らなかった: " + "。".join(probs))
        return 2
    for w in node.warnings():
        print("注意: " + w)
    res, path = node.measure(kind, thr, steer)
    print(f"→ {res.message}\n記録: {path}")
    if res.stalled:
        return 3
    if res.kind == "brake":   # ブレーキの回は、ブレーキの値に使えるかで決める（止める前の速さが出なくても、ブレーキは測れていることがある）
        return 0 if res.brake_ok else 1
    return 0 if res.ok else 1


def _ask(prompt: str) -> str:
    return input(prompt).strip().lower()


def _interactive(node: MarkerCheck) -> None:
    """聞きながら、決まったスロットル・ハンドルを全部測る"""
    cfg, mc = node.cfg, node.cfg["marker_check"]
    floor_thr = float(cfg["speed_model"]["min_throttle"])
    print(__doc__[__doc__.index("用意:"):])
    node.wait_ready(float(mc["ready_wait_s"]))
    print("\n".join(node.status_lines()))
    for w in node.warnings():
        print("注意: " + w)
    results: list[RunResult] = []

    def one(kind: str, thr: float, steer: float, label: str, hint: str) -> str:
        """1 つのスロットル・ハンドルを、測れるまで繰り返す。返す値: "" / "s" / "q" """
        while True:
            time.sleep(0.3)
            f = node.marker()
            where = "見えない" if f is None else f"{f.x:.2f}m（向きのずれ {math.degrees(math.atan2(f.y, f.x)):+.0f}°）"
            ans = _ask(f"[{label}] {hint}マーカーまで {where}。Enter で走る / s で飛ばす / q で終わる: ")
            if ans in ("q", "s"):
                return ans
            probs = node.problems(kind, steer, thr)
            if probs:
                print("  → " + "。".join(probs) + "。直してから、もう一度 Enter")
                continue
            res, path = node.measure(kind, thr, steer)
            print(f"  → {res.message}（記録: {path.name}）")
            results.append(res)
            done = res.brake_ok if res.kind == "brake" else res.ok   # ブレーキの回は、ブレーキの値に使える回が測れたら次へ
            if done or res.stalled or (res.turn is not None and not res.turn.direction_ok):
                return ""

    try:
        print("=== 1. まっすぐ（マーカーの正面から近づく）===")
        for thr in [float(x) for x in mc["throttles"]]:
            if thr < floor_thr:
                print(f"[スロットル {thr:.3f}] いちばん弱いスロットル {floor_thr} より弱いので飛ばす")
                continue
            if one("straight", thr, 0.0, f"スロットル {thr:.3f}", "") == "q":
                return
        print("\n=== 2. ブレーキ（まっすぐと同じに置く。止める指令のあと、止まるまで測る）===")
        for thr in [float(x) for x in mc["brake_throttles"]]:
            thr = max(thr, floor_thr)
            if one("brake", thr, 0.0, f"ブレーキ スロットル {thr:.3f}", "") == "q":
                return
        print("\n=== 3. 曲がる（ハンドルを切って前に走る）===")
        thr = max(float(mc["turn_throttle"]), floor_thr)
        for steer in [float(x) for x in mc["steers"]]:
            end = max(node.offsets, key=lambda i: -steer * node.offsets[i])
            hint = f"車を{_side(-steer)}の端の {end} 番に向けて置く。"
            if one("turn", thr, steer, f"ハンドル {_side(steer)} {abs(steer):.0%}", hint) == "q":
                return
    except EOFError:
        print()
    finally:
        node.stop()
        print("\n" + "\n".join(report_lines(node.run_cfg(), results)))


if __name__ == "__main__":
    main()
