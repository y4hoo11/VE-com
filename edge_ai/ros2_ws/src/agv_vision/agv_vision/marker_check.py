"""実機の本当の速さと曲がり方を、ArUco マーカーで測る道具（2026-12-16 から）。

robot.yaml の speed_model（gain_mps・deadband）と vehicle.max_steer_deg を実機に合わせ、
シミュレーターと Nav2 の速さ・曲がり方を実機に近づけるために使う。

PC1 の ve_con_ros2 コンテナの中で動かす（ラズパイは robot.launch.py を動かしたまま。run_pc1.sh・Web の手動操縦は止める）:

    docker exec -it ve_con_ros2 bash
    source /opt/ros/humble/setup.bash && cd /workspace/ros2_ws && colcon build --symlink-install && source install/setup.bash
    ros2 run agv_vision marker_check --ros-args \\
      --params-file src/agv_main/config/robot.yaml --params-file src/agv_vision/config/vision.yaml

用意: マーカー（marker_check.marker_id。ふつうは 0 番、一辺 25cm）を壁に貼る。下辺の高さは 5cm（marker_z = 中心の高さ）。

やり方:
  1. まっすぐ: 車をマーカーの正面 2.7〜3.5m に、マーカーへまっすぐ向けて置く。Enter で決まったスロットルで近づき、
     カメラからマーカーまで stop_at（1.7m）で止まる。スロットルを変えて何回か測る
  2. 曲がる: マーカーまで 1.8〜3.0m に置く。左に曲がる回は、車をマーカーより 10° ほど右に向ける
     （マーカーが画面の左の端の近くに映る）。右に曲がる回はその逆。Enter で、ハンドルを決まった量切って前に走り、
     マーカーが画面から出たら止まる（C270 は左右の画角が約 45° なので、向きが 25〜30° 変わる間を測る）
  3. 最後に robot.yaml・nav2_params.yaml に書くおすすめの値と、シミュレーターとの比べが出る
  s + Enter でその回を飛ばす、q + Enter で終わる

モーターを守るために:
  - speed_model.min_throttle（0.087）より弱いスロットルでは走らせない（ラズパイも下限より弱くしない）
  - スロットルを出しているのに stall_s 秒（1 秒）動かなければ、すぐ止める
  - 1 回に走るのは最長 max_s 秒。ラズパイの安全ガードはいつでも効く。Ctrl+C でも必ず止まる
"""
from __future__ import annotations

import json
import math
import statistics
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import rclpy
from geometry_msgs.msg import Twist
from rclpy.node import Node
from sensor_msgs.msg import CompressedImage, Image
from std_msgs.msg import String

from agv_main.ros_utils import LATCHED, SENSOR, declare_tree
from agv_main.speed_fit import fit_speed_model

from .aruco_core import ArucoLocalizer, MarkerDef
from .marker_fit import PoseSample, is_stalled, recommend, straight_speed, turn_result

DEFAULTS = {
    "vehicle": {"wheelbase": 0.257, "max_steer_deg": 25.0, "max_steer_rate": 1.5},
    "speed_model": {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "min_throttle": 0.087},
    "camera_mount": {"x": 0.215, "y": -0.02, "z": 0.05, "pitch_deg": 0.0, "yaw_deg": 0.0},
    "aruco_dict": "DICT_4X4_50",
    "marker_size": 0.25,
    "min_size_px": 60.0,
    "calib_file": "",
    "image_transport": "compressed",
    "marker_check": {
        "marker_id": 0,
        "marker_z": 0.175,              # マーカーの中心の床からの高さ [m]（下辺 0.05 + 一辺の半分 0.125）
        "max_distance": 3.5,            # これより遠いマーカーは使わない [m]
        "throttles": [0.10, 0.13, 0.16],   # まっすぐで測るスロットル（min_throttle より弱いものは飛ばす）
        "steers": [1.0, -1.0, 0.6],     # 曲がる回のハンドル（左が +。1.0 = いっぱい）
        "turn_throttle": 0.10,          # 曲がる回のスロットル
        "stop_at": 1.7,                 # まっすぐの回は、マーカーまでこの距離 [m] で止める（安全ガードの減速 約 1.4m より手前）
        "min_start": 2.7,               # まっすぐの回は、マーカーまでこれより遠くから走り出す [m]
        "max_s": 6.0,                   # 1 回の最長の走る時間 [s]
        "accel_s": 0.7,                 # 走り出しのこの秒数は加速中なので、速さの計算に使わない
        "steer_settle_s": 0.3,          # 曲がる回は、走り出す前にハンドルを切り、切り終わるまで（左いっぱい→右いっぱいで
                                        #   2 ÷ vehicle.max_steer_rate 秒）に加えて、この秒数待つ
        "stall_s": 1.0,                 # スロットルを出してこの秒数動かなければ止める
        "stall_move": 0.03,             # 「動いた」とみなす距離 [m]（1 秒の前半と後半の、平均の位置の差）
        "lost_s": 0.6,                  # マーカーがこの秒数見えなければ止める
        # 今の nav2_params.yaml の値（おすすめの値を出すのに使う）
        "nav2_desired_linear_vel": 0.40,
        "nav2_min_approach_linear_velocity": 0.12,
        "nav2_regulated_linear_scaling_min_speed": 0.15,
    },
}


def _share(pkg: str, *parts) -> str:
    try:
        from ament_index_python.packages import get_package_share_directory
        return str(Path(get_package_share_directory(pkg), *parts))
    except Exception:
        return ""


class MarkerCheck(Node):
    def __init__(self):
        super().__init__("marker_check")
        self.cfg = declare_tree(self, DEFAULTS)
        mc = self.cfg["marker_check"]
        self.mid = int(mc["marker_id"])
        vision = {"aruco_dict": self.cfg["aruco_dict"], "marker_size": self.cfg["marker_size"],
                  "max_marker_distance": float(mc["max_distance"]), "min_size_px": self.cfg["min_size_px"]}
        calib = str(self.cfg["calib_file"]) or _share("agv_main", "config", "camera_calib.yaml")
        # マーカーを原点に置き、表を +x に向ける（車はマーカーの前 = x がプラスの側にいる）
        marker = MarkerDef(self.mid, "wall", 0.0, 0.0, float(mc["marker_z"]), 0.0)
        self.loc = ArucoLocalizer(vision, self.cfg["camera_mount"], calib, {self.mid: marker})
        self.pub = self.create_publisher(Twist, "cmd_vel", 10)
        if str(self.cfg["image_transport"]) == "raw":
            self.create_subscription(Image, "camera/image_raw", self._on_raw, SENSOR)
        else:
            self.create_subscription(CompressedImage, "camera/image_raw/compressed", self._on_compressed, SENSOR)
        self.create_subscription(String, "agv/safety", self._on_safety, LATCHED)
        self.lock = threading.Lock()
        self.seen_at = 0.0                      # マーカーが最後に見えた時刻（この PC の時計）
        self.front: PoseSample | None = None    # カメラから見たマーカー（車体の向きで、x が前・y が左）
        self.rec_front: list[PoseSample] | None = None   # 走っている間だけ記録する
        self.rec_drive: list[tuple[float, float]] | None = None   # ラズパイが実際に出した (スロットル, ハンドル)
        self.safety = ""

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
        t = stamp if stamp > 0 else time.time()
        for obs in self.loc.detect(frame):
            if obs.id != self.mid or obs.range_h is None or obs.bearing is None:
                continue
            front = PoseSample(t, obs.range_h * math.cos(obs.bearing), obs.range_h * math.sin(obs.bearing))
            with self.lock:
                self.seen_at = time.time()
                self.front = front
                if self.rec_front is not None:
                    self.rec_front.append(front)
            return

    def _on_safety(self, m: String) -> None:
        try:
            d = json.loads(m.data)
        except ValueError:
            return
        self.safety = str(d.get("state", ""))
        with self.lock:
            if self.rec_drive is not None and abs(float(d.get("throttle", 0.0))) > 0.0:
                self.rec_drive.append((float(d.get("throttle", 0.0)), float(d.get("steer", 0.0))))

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

    def visible(self) -> bool:
        return time.time() - self.seen_at < float(self.cfg["marker_check"]["lost_s"])

    def run(self, thr: float, steer: float, straight: bool) -> tuple[list[PoseSample], list[tuple[float, float]], str]:
        """1 回走る。(位置の記録, ラズパイが出した (スロットル, ハンドル), 止めた理由)"""
        mc = self.cfg["marker_check"]
        v = self.speed_for(thr)
        w = self.omega_for(v, steer)
        why = "時間切れ"
        try:
            if not straight:   # 止まったままハンドルだけ切る（CmdVelConverter: 0.5 rad/s でいっぱい）
                rate = float(self.cfg["vehicle"]["max_steer_rate"])
                settle = (2.0 / rate if rate > 0 else 0.0) + float(mc["steer_settle_s"])
                t0 = time.time()
                while time.time() - t0 < settle:
                    self.send(0.0, 0.5 * steer)
                    time.sleep(0.05)
            with self.lock:
                self.rec_front, self.rec_drive = [], []
            t0 = time.time()
            while time.time() - t0 < float(mc["max_s"]):
                self.send(v, w)
                time.sleep(0.05)
                with self.lock:
                    rec = list(self.rec_front)
                    front = self.front
                if not self.visible():
                    why = "マーカーが見えなくなった"
                    break
                if straight and front is not None and front.x <= float(mc["stop_at"]):
                    why = f"マーカーまで {front.x:.2f}m で止めた"
                    break
                if time.time() - t0 > float(mc["accel_s"]) and self.safety not in ("", "CLEAR"):
                    why = f"安全ガードが {self.safety} になった"
                    break
                if is_stalled(rec, float(mc["stall_s"]), float(mc["stall_move"])):
                    why = "STALL"
                    break
        finally:
            self.stop()
        with self.lock:
            rec = self.rec_front or []
            drive = self.rec_drive or []
            self.rec_front = self.rec_drive = None
        return rec, drive, why


def _actual(drive: list[tuple[float, float]], thr: float, steer: float) -> tuple[float, float, str]:
    """ラズパイが実際に出したスロットル・ハンドル（届かなければ指令の値）と、気をつけること"""
    if not drive:
        return thr, steer, "（ラズパイが出した値が届かないので、指令の値で計算）"
    thrs = [d[0] for d in drive]
    note = ""
    if max(thrs) - min(thrs) > 0.005:
        note = "（走っている途中でスロットルが変わった。robot.yaml の autocal.apply_speed・apply_steer を false にして測り直すと正確）"
    return statistics.median(thrs), statistics.median(d[1] for d in drive), note


def _ask(prompt: str) -> str:
    return input(prompt).strip().lower()


def main(args=None):
    rclpy.init(args=args)
    node = MarkerCheck()
    threading.Thread(target=rclpy.spin, args=(node,), daemon=True).start()
    cfg, mc = node.cfg, node.cfg["marker_check"]
    sm, veh = cfg["speed_model"], cfg["vehicle"]
    floor_thr = float(sm["min_throttle"])
    L = float(veh["wheelbase"])
    print(__doc__[__doc__.index("用意:"):])
    print(f"今の robot.yaml: gain_mps {sm['gain_mps']}  deadband {sm['deadband']}  max_steer_deg {veh['max_steer_deg']}"
          f"  いちばん弱いスロットル {floor_thr}\n")
    straight_res: list[tuple[float, float]] = []                       # (スロットル, 本当の速さ)
    turn_res: list[tuple[float, float, object]] = []                   # (スロットル, ハンドル, TurnResult)
    quit_all = False
    try:
        print("=== 1. まっすぐ（マーカーの正面から近づく）===")
        for thr in [float(x) for x in mc["throttles"]]:
            if thr < floor_thr:
                print(f"[スロットル {thr:.3f}] いちばん弱いスロットル {floor_thr} より弱いので飛ばす")
                continue
            while True:
                time.sleep(0.3)
                f = node.front if node.visible() else None
                where = "見えない" if f is None else f"{f.x:.2f}m（向きのずれ {math.degrees(math.atan2(f.y, f.x)):+.0f}°）"
                ans = _ask(f"[スロットル {thr:.3f}] マーカーまで {where}。Enter で走る / s で飛ばす / q で終わる: ")
                if ans in ("q", "s"):
                    break
                if f is None or f.x < float(mc["min_start"]) or abs(math.atan2(f.y, f.x)) > math.radians(15):
                    print(f"  → マーカーまで {float(mc['min_start']):.1f}m 以上はなし、マーカーにまっすぐ向けてから、もう一度 Enter")
                    continue
                rec, drive, why = node.run(thr, 0.0, straight=True)
                if why == "STALL":
                    print(f"  → スロットル {thr:.3f} で動かなかったので止めた。モーターが焼けないよう、このスロットルは使わない")
                    break
                a_thr, _, note = _actual(drive, thr, 0.0)
                v = straight_speed(rec, skip_s=float(mc["accel_s"]))
                if v is None:
                    print(f"  → 測れなかった（{why}。走れた時間が短い）。もっと遠くから、もう一度")
                    continue
                print(f"  → 本当の速さ {v:.3f} m/s（スロットル {a_thr:.3f}。今の換算では "
                      f"{float(sm['gain_mps']) * (a_thr - float(sm['deadband'])):.3f} m/s。{why}）{note}")
                straight_res.append((a_thr, v))
                break
            if ans == "q":
                quit_all = True
                break

        if not quit_all:
            print("\n=== 2. 曲がる（ハンドルを切って前に走る）===")
            thr = float(mc["turn_throttle"])
            if thr < floor_thr:
                print(f"曲がる回のスロットル {thr} が、いちばん弱いスロットル {floor_thr} より弱いので {floor_thr} で走る")
                thr = floor_thr
            for steer in [float(x) for x in mc["steers"]]:
                side = "左" if steer > 0 else "右"
                other = "右" if steer > 0 else "左"
                while True:
                    time.sleep(0.3)
                    f = node.front if node.visible() else None
                    where = "見えない" if f is None else f"{f.x:.2f}m"
                    ans = _ask(f"[ハンドル {side} {abs(steer):.0%}] 車をマーカーより 10° ほど{other}に向けて置く。"
                               f"マーカーまで {where}。Enter で走る / s で飛ばす / q で終わる: ")
                    if ans in ("q", "s"):
                        break
                    if f is None:
                        print("  → マーカーが見えない。マーカーまで 1.8〜3.0m に置いて、もう一度 Enter")
                        continue
                    rec, drive, why = node.run(thr, steer, straight=False)
                    if why == "STALL":
                        print(f"  → スロットル {thr:.3f} で動かなかったので止めた。marker_check.turn_throttle を 0.01 上げて測り直す")
                        break
                    a_thr, a_steer, note = _actual(drive, thr, steer)
                    kappa0 = math.tan(a_steer * math.radians(float(veh["max_steer_deg"]))) / L
                    r = turn_result(rec, L, a_steer, cam=node.loc.camera_xy, kappa0=kappa0, skip_s=float(mc["accel_s"]))
                    if r is None:
                        print(f"  → 測れなかった（{why}。向きが 10° も変わらなかった）。マーカーが画面の端に映るように置いて、もう一度")
                        continue
                    if not r.direction_ok:
                        print("  → ハンドルと逆に曲がった。ESP32 のハンドルの向き（steer_invert）を確かめる")
                        break
                    print(f"  → 半径 {r.radius:.2f}m・本当の舵角 {r.steer_deg:.1f}°（いっぱいなら {r.max_steer_deg:.1f}°）・"
                          f"回る速さ {math.degrees(abs(r.yaw_rate)):.0f}°/秒・速さ {r.speed:.2f} m/s"
                          f"（向きが {abs(r.sweep_deg):.0f}° 変わる間を測った。方向のずれ {r.bearing_err_deg:.2f}°。{why}）{note}")
                    if r.bearing_err_deg > 0.5:
                        print("    ※ 方向のずれが大きい（滑った・マーカーを見まちがえた など）。測り直すと正確")
                    turn_res.append((a_thr, a_steer, r))
                    break
                if ans == "q":
                    break
    except (KeyboardInterrupt, EOFError):
        print()
    finally:
        node.stop()

    _report(cfg, straight_res, turn_res)
    node.destroy_node()
    rclpy.shutdown()


def _report(cfg, straight_res, turn_res) -> None:
    sm, veh, mc = cfg["speed_model"], cfg["vehicle"], cfg["marker_check"]
    old_gain, old_db = float(sm["gain_mps"]), float(sm["deadband"])
    old_steer, L = float(veh["max_steer_deg"]), float(veh["wheelbase"])
    if not straight_res and not turn_res:
        print("\n測れた回が無いので、おすすめの値は出せない")
        return
    print("\n=== 結果 ===")
    for thr, v in straight_res:
        print(f"  まっすぐ  スロットル {thr:.3f} → 本当の速さ {v:.3f} m/s（今の換算 {old_gain * (thr - old_db):.3f} m/s）")
    for thr, steer, r in turn_res:
        w_now = old_gain * (thr - old_db) * math.tan(steer * math.radians(old_steer)) / L
        print(f"  曲がる    ハンドル {steer:+.2f}・スロットル {thr:.3f} → 回る速さ {math.degrees(abs(r.yaw_rate)):.0f}°/秒"
              f"（今の換算 {math.degrees(abs(w_now)):.0f}°/秒）・本当の舵角 {r.steer_deg:.1f}°")

    gain, db = old_gain, old_db
    if straight_res:
        fit = fit_speed_model(straight_res, old_db)
        if fit:
            gain, db = fit
        else:
            print("\n速さの換算を出せなかった（速さがほとんど 0 など）。車が動いているか確かめる")
    steer_deg = None
    good = [r for _, s, r in turn_res if r.bearing_err_deg <= 0.5]
    full = [r for _, s, r in turn_res if abs(s) >= 0.9 and r in good]
    pick = full or good
    if pick:
        steer_deg = sum(r.max_steer_deg for r in pick) / len(pick)
    elif turn_res:
        print("\n曲がる回は、どれも方向のずれが 0.5° より大きかった（滑った・マーカーを見まちがえた など）。"
              "舵角のおすすめは出さない。測り直す")

    rec = recommend(gain, db, steer_deg, min_throttle=float(sm["min_throttle"]), wheelbase=L,
                    old_gain=old_gain, old_deadband=old_db, cruise_now=float(mc["nav2_desired_linear_vel"]),
                    approach_now=float(mc["nav2_min_approach_linear_velocity"]),
                    scaling_min_now=float(mc["nav2_regulated_linear_scaling_min_speed"]))
    if straight_res and not rec.floor_moves:
        print(f"\n※ 測った deadband {rec.deadband:.3f} が、いちばん弱いスロットル {float(sm['min_throttle'])} 以上。"
              "このスロットルではモーターが回らずに焼けるおそれがある。min_throttle を上げるか相談する"
              "（min_speed・Nav2 のいちばん遅い速さのおすすめは出さない）")
    print("\nrobot.yaml（agv_main/config）に書く値（おすすめ）:")
    if straight_res:
        print(f"    speed_model.deadband: {rec.deadband:.3f}")
        print(f"    speed_model.gain_mps: {rec.gain_mps:.2f}")
        if rec.floor_moves:
            print(f"    speed_model.min_speed: {rec.min_speed:.2f}      # いちばん弱いスロットル {float(sm['min_throttle'])} で出る速さ")
        if len(straight_res) == 1:
            print("    ※ 1 つのスロットルだけで測ったので、deadband は今のまま。2 つ以上で測るともっと正確")
    if steer_deg is not None:
        print(f"    vehicle.max_steer_deg: {steer_deg:.1f}")
    print("  シミュレーターは robot.yaml の値で走る（sim.true_* が 0 のとき）ので、書けば実機と同じ速さ・曲がり方になる")

    print("\nnav2_params.yaml（agv_navigation/config）に書く値（おすすめ）:")
    if straight_res:
        if rec.floor_moves:
            print(f"    min_approach_linear_velocity: {rec.nav2_min_approach:.2f}")
            print(f"    regulated_linear_scaling_min_speed: {rec.nav2_scaling_min:.2f}")
        print(f"    desired_linear_vel: {rec.cruise_speed:.2f}   # 今の巡航（{float(mc['nav2_desired_linear_vel'])} m/s の指令）と"
              f"同じ強さで、実機が本当に出している速さ")
        print("      ※ velocity_smoother の max_velocity の 1 つ目は desired_linear_vel 以上にする")
        if rec.cruise_speed > 0.50:
            print("      ※ Web の設定「最高速度」は 0.50 m/s までなので、届くと巡航は 0.50 m/s に下がる（driving_limits.py）")
    if rec.turning_radius is not None:
        print(f"    minimum_turning_radius: {rec.turning_radius:.2f}   # = ホイールベース / tan(舵角) + 余裕 0.05m")


if __name__ == "__main__":
    main()
