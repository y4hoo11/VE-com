"""PC1 で動かす ROS ノード: 運行管理システムの設定「最高速度」を、Nav2 の速さの上限に効かせる（SETTINGS-064）。

    agv/driving_config (String JSON, ラッチ。mqtt_bridge が agv/config/driving から) ─► このノード
      ─► controller_server の FollowPath.desired_linear_vel（巡航の速さ）= 最高速度
      ─► velocity_smoother の max_velocity・min_velocity（前へは最高速度まで。後ろへは nav2_params.yaml の値と最高速度の遅い方まで）

手動操縦（mission_manager の MANUAL_DRIVE）は Nav2 を通らずに cmd_vel を出すので、最高速度は効かない（仕様は「自律走行で超えない」）。

2 秒ごとに Nav2 の今の値を読み、効かせたい値と違えば書き換える。
Nav2 がまだ起動していない・起き直して nav2_params.yaml の値に戻った・書き換えに失敗した、のどれでも効かせ直す。
velocity_smoother のもとの値（横・回転・後ろへの上限）は、launch が nav2_params.yaml から読んで渡す
（Nav2 から読むと、このノードが起き直したときに、自分が前に書き換えた値をもとの値と取り違えるため）。
"""
from __future__ import annotations

import time

import rclpy
from rcl_interfaces.srv import GetParameters, SetParameters
from rclpy.node import Node
from rclpy.parameter import Parameter
from std_msgs.msg import String

from agv_main.driving_limits import nav2_velocity_limits, parse_driving_limits  # 同じワークスペースの小物
from agv_main.ros_utils import LATCHED, parse_json

CHECK_S = 2.0       # Nav2 の値を読み直す間隔
TIMEOUT_S = 5.0     # 呼んだサービスの応答をこれだけ待って、来なければあきらめて次の見直しでやり直す
TOLERANCE = 1e-6


class SpeedLimit(Node):
    def __init__(self):
        super().__init__("speed_limit")
        self.declare_parameter("controller_node", "controller_server")
        self.declare_parameter("controller_plugin", "FollowPath")
        self.declare_parameter("smoother_node", "velocity_smoother")
        # nav2_params.yaml の velocity_smoother の値（navigation.launch.py が渡す）
        self.declare_parameter("base_max_velocity", [0.5, 0.0, 2.0])
        self.declare_parameter("base_min_velocity", [-0.3, 0.0, -2.0])
        ctrl = str(self.get_parameter("controller_node").value)
        smoother = str(self.get_parameter("smoother_node").value)
        self.desired_name = f"{self.get_parameter('controller_plugin').value}.desired_linear_vel"
        self.base = (list(self.get_parameter("base_max_velocity").value), list(self.get_parameter("base_min_velocity").value))
        self.get_ctrl = self.create_client(GetParameters, f"{ctrl}/get_parameters")
        self.set_ctrl = self.create_client(SetParameters, f"{ctrl}/set_parameters")
        self.get_smoother = self.create_client(GetParameters, f"{smoother}/get_parameters")
        self.set_smoother = self.create_client(SetParameters, f"{smoother}/set_parameters")

        self.wanted: float | None = None     # 効かせたい最高速度（届くまでは None。nav2_params.yaml のまま）
        self.busy_since: float | None = None  # サービスを呼んでいる途中なら、呼んだ時刻
        self.applied: float | None = None     # ログに出した、最後に効かせた値
        self.create_subscription(String, "agv/driving_config", self._on_config, LATCHED)
        self.create_timer(CHECK_S, self._check)

    def _on_config(self, msg: String) -> None:
        limits = parse_driving_limits(parse_json(msg))
        if limits is None:
            self.get_logger().warn(f"最高速度の形が違うので使いません: {msg.data}")
            return
        self.wanted = limits.max_speed
        self._check()

    def _ready(self) -> bool:
        return all(c.service_is_ready() for c in (self.get_ctrl, self.set_ctrl, self.get_smoother, self.set_smoother))

    def _call_all(self, calls: dict, then) -> None:
        """calls（名前 → future）がそろって終わったら then(結果) を呼ぶ。TIMEOUT_S のあいだ応答が無ければ、次の見直しでやり直す"""
        self.busy_since = time.monotonic()
        results: dict = {}

        def done(name):
            def cb(future):
                try:
                    results[name] = future.result()
                except Exception:  # noqa: BLE001
                    results[name] = None
                if len(results) == len(calls):
                    self.busy_since = None
                    then(results)
            return cb

        for name, future in calls.items():
            future.add_done_callback(done(name))

    def _check(self) -> None:
        """Nav2 の今の値を読み、効かせたい値と違えば書き換える"""
        if self.wanted is None or not self._ready():
            return
        if self.busy_since is not None:
            if time.monotonic() - self.busy_since < TIMEOUT_S:
                return
            self.get_logger().warn("Nav2 から応答が無いので、もう一度読み直します")
        speed = self.wanted
        self._call_all({
            "ctrl": self.get_ctrl.call_async(GetParameters.Request(names=[self.desired_name])),
            "smoother": self.get_smoother.call_async(GetParameters.Request(names=["max_velocity", "min_velocity"])),
        }, lambda r: self._on_current(speed, r))

    def _on_current(self, speed: float, results: dict) -> None:
        vmax, vmin = nav2_velocity_limits(speed, *self.base)
        try:
            desired = results["ctrl"].values[0].double_value
            cur_max, cur_min = (list(v.double_array_value) for v in results["smoother"].values)
        except Exception:  # noqa: BLE001
            return   # 読めなかった（次の見直しでやり直す）
        same = lambda a, b: len(a) == len(b) and all(abs(x - y) < TOLERANCE for x, y in zip(a, b))  # noqa: E731
        if abs(desired - speed) < TOLERANCE and same(cur_max, vmax) and same(cur_min, vmin):
            return
        self._call_all({
            "ctrl": self.set_ctrl.call_async(SetParameters.Request(parameters=[
                Parameter(self.desired_name, Parameter.Type.DOUBLE, speed).to_parameter_msg()])),
            "smoother": self.set_smoother.call_async(SetParameters.Request(parameters=[
                Parameter("max_velocity", Parameter.Type.DOUBLE_ARRAY, vmax).to_parameter_msg(),
                Parameter("min_velocity", Parameter.Type.DOUBLE_ARRAY, vmin).to_parameter_msg()])),
        }, lambda r: self._on_set(speed, r))

    def _on_set(self, speed: float, results: dict) -> None:
        ok = all(r is not None and all(x.successful for x in r.results) for r in results.values())
        if ok:
            self.get_logger().info(f"自律走行の最高速度を {speed} m/s にしました" + ("（Nav2 が戻っていたので効かせ直した）" if self.applied == speed else ""))
            self.applied = speed
        else:
            self.get_logger().warn(f"Nav2 の速さの上限を書き換えられませんでした（{CHECK_S:.0f} 秒後にやり直します）")


def main(args=None):
    rclpy.init(args=args)
    node = SpeedLimit()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
