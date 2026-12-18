"""速さの換算（その車の vehicles/<車両 ID>/robot.yaml の speed_model の gain_mps・deadband）を実測で決める道具。

ラズパイの agv_robot コンテナの中で動かす（ほかの操縦の道具・Nav2・Web の手動操縦は止めておく）:

    docker exec -it agv_robot bash
    source /opt/ros/humble/setup.bash && source /workspace/ros2_ws/install/setup.bash
    ros2 run agv_main speed_check --ros-args --params-file /workspace/ros2_ws/src/agv_main/config/robot.yaml \
        --params-file /workspace/ros2_ws/src/agv_main/config/vehicles/AGV-01/robot.yaml   # AGV-01 はその車の ID

やり方:
  1. 車を、壁の正面から 4m 以上はなして、壁にまっすぐ向けて置く（間に物を置かない）
  2. Enter を押すと、決まった速さの指令（0.10・0.20・0.30 m/s）でまっすぐ走る
  3. 壁まで stop_at（2.0m）になったら止まる。LiDAR で測った「壁までの距離が縮む速さ」が本当の速さ
  4. 車を元の位置に戻して、次の速さへ（Enter）。q + Enter で途中で終わる
  5. 最後に gain_mps・deadband のおすすめの値が出るので、その車の vehicles/<車両 ID>/robot.yaml の speed_model に書く

安全: 走るのは Enter を押した 1 回ごと、最長 max_s 秒。ラズパイの安全ガードはいつでも効く（物が近ければ止まる）。
Ctrl+C でも必ず止まる。安全ガードが減速・停止したら、その回の測定はそこまで（減速中の速さは使わない）。
"""
from __future__ import annotations

import json
import threading
import time

import rclpy
from geometry_msgs.msg import Twist
from rclpy.node import Node
from sensor_msgs.msg import LaserScan
from std_msgs.msg import String

from .drive_model import SpeedModel
from .ros_utils import LATCHED, SENSOR, declare_tree
from .speed_fit import closing_speed, fit_speed_model, front_distance

DEFAULTS = {
    "laser": {"yaw_deg": 0.0},
    "speed_model": {"deadband": 0.06, "gain_mps": 2.4, "min_speed": 0.08, "reverse_scale": 1.0},
    "speed_check": {
        "speeds": [0.10, 0.20, 0.30],   # 指令する速さ [m/s]
        "stop_at": 2.0,                 # 壁までこの距離 [m] になったら止める（安全ガードの減速の範囲より遠く）
        "min_start": 3.5,               # 走り出す前に、壁までこれより遠いこと [m]
        "max_s": 8.0,                   # 1 回の最長の走る時間 [s]
        "accel_s": 1.0,                 # 走り出しのこの秒数は加速中なので測定に使わない
    },
}


class SpeedCheck(Node):
    def __init__(self):
        super().__init__("speed_check")
        self.cfg = declare_tree(self, DEFAULTS)
        self.sm = SpeedModel(dict(self.cfg["speed_model"]))
        self.pub = self.create_publisher(Twist, "cmd_vel", 10)
        self.create_subscription(LaserScan, "scan", self._on_scan, SENSOR)
        self.create_subscription(String, "agv/safety", self._on_safety, LATCHED)
        self.lock = threading.Lock()
        self.front: float | None = None
        self.front_t = 0.0
        self.samples: list[tuple[float, float]] | None = None   # 測定中だけ記録する
        self.safety = ""

    def _on_scan(self, m: LaserScan) -> None:
        d = front_distance(m.ranges, m.angle_min, m.angle_increment, float(self.cfg["laser"]["yaw_deg"]))
        now = time.time()
        with self.lock:
            self.front, self.front_t = d, now
            if self.samples is not None and d is not None:
                self.samples.append((now, d))

    def _on_safety(self, m: String) -> None:
        try:
            self.safety = str(json.loads(m.data).get("state", ""))
        except ValueError:
            pass

    def drive(self, v: float) -> None:
        t = Twist()
        t.linear.x = float(v)
        self.pub.publish(t)

    def stop(self) -> None:
        for _ in range(5):
            self.drive(0.0)
            time.sleep(0.02)

    def run_once(self, v: float) -> tuple[float | None, str]:
        """1 回走って、本当の速さ [m/s] と、その回の様子（説明）を返す"""
        sc = self.cfg["speed_check"]
        with self.lock:
            self.samples = []
        t0 = time.time()
        why = "時間切れ"
        try:
            while time.time() - t0 < float(sc["max_s"]):
                self.drive(v)
                time.sleep(0.05)
                with self.lock:
                    d, dt = self.front, time.time() - self.front_t
                if d is None or dt > 0.5:
                    why = "正面の壁が見えなくなった"
                    break
                if d <= float(sc["stop_at"]):
                    why = f"壁まで {d:.2f}m で止めた"
                    break
                if time.time() - t0 > float(sc["accel_s"]) and self.safety not in ("", "CLEAR"):
                    why = f"安全ガードが {self.safety} になった"
                    break
        finally:
            self.stop()
        with self.lock:
            samples, self.samples = self.samples or [], None
        return closing_speed(samples, skip_s=float(sc["accel_s"])), why


def main(args=None):
    rclpy.init(args=args)
    node = SpeedCheck()
    spin = threading.Thread(target=rclpy.spin, args=(node,), daemon=True)
    spin.start()
    sc = node.cfg["speed_check"]
    sm = node.sm
    print(__doc__.split("\n\n")[2])
    print(f"今の robot.yaml: gain_mps {sm.gain}  deadband {sm.deadband}\n")
    results: list[tuple[float, float, float]] = []   # (指令 [m/s], スロットル, 本当の速さ [m/s])
    try:
        for v in [float(x) for x in sc["speeds"]]:
            thr = sm.drive_thr(v)
            while True:
                time.sleep(0.3)
                d = node.front
                where = "見えない" if d is None else f"{d:.2f}m"
                ans = input(f"[{v:.2f} m/s（スロットル {thr:.3f}）] 正面の壁まで {where}。"
                            f"Enter で走る / s で飛ばす / q で終わる: ").strip().lower()
                if ans in ("q", "s"):
                    break
                if d is None or d < float(sc["min_start"]):
                    print(f"  → 壁まで {float(sc['min_start']):.1f}m 以上はなして、まっすぐ向けてから、もう一度 Enter")
                    continue
                real, why = node.run_once(v)
                if real is None:
                    print(f"  → 測れなかった（{why}。走れた時間が短い）。もっと壁からはなして、もう一度")
                    continue
                print(f"  → 本当の速さ {real:.3f} m/s（今の換算では {sm.thr_to_speed(thr):.3f} m/s。{why}）")
                results.append((v, thr, real))
                break
            if ans == "q":
                break
    except (KeyboardInterrupt, EOFError):
        print()
    finally:
        node.stop()

    if results:
        print("\n=== 結果 ===")
        for v, thr, real in results:
            print(f"  指令 {v:.2f} m/s  スロットル {thr:.3f}  →  本当の速さ {real:.3f} m/s")
        fit = fit_speed_model([(thr, real) for _, thr, real in results], sm.deadband)
        if fit:
            g, db = fit
            print("\nrobot.yaml の speed_model をこう書き換える（おすすめ）:")
            print(f"      deadband: {db:.3f}")
            print(f"      gain_mps: {g:.2f}")
            if len(results) == 1:
                print("  ※ 1 つの速さだけで測ったので、deadband は今のまま。2 つ以上で測るともっと正確")
        else:
            print("\n換算の値を出せなかった（速さがほとんど 0 など）。車が動いているか確かめてね")
    node.destroy_node()
    rclpy.shutdown()


if __name__ == "__main__":
    main()
