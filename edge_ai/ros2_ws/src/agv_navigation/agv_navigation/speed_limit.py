"""PC1 で動かす ROS ノード: 運行管理システムの設定「最高速度」を、Nav2 の速さの上限に効かせる（SETTINGS-064）。

    agv/driving_config (String JSON, ラッチ。mqtt_bridge が agv/config/driving から) ─► このノード
      ─► controller_server の FollowPath.desired_linear_vel（巡航の速さ）= 最高速度
      ─► velocity_smoother の max_velocity・min_velocity（前へは最高速度まで。後ろへは nav2_params.yaml の値と最高速度の遅い方まで）

手動操縦（mission_manager の MANUAL_DRIVE）は Nav2 を通らずに cmd_vel を出すので、最高速度は効かない（仕様は「自律走行で超えない」）。
Nav2 がまだ起動していない・書き換えに失敗したときは、2 秒ごとに書き換え直す。
velocity_smoother のもとの値（横・回転・後ろへの上限）は、最初に読んだものを覚えておく。
"""
from __future__ import annotations

import rclpy
from rcl_interfaces.srv import GetParameters, SetParameters
from rclpy.node import Node
from rclpy.parameter import Parameter
from std_msgs.msg import String

from agv_main.driving_limits import nav2_velocity_limits, parse_driving_limits  # 同じワークスペースの小物
from agv_main.ros_utils import LATCHED, parse_json

RETRY_S = 2.0


class SpeedLimit(Node):
    def __init__(self):
        super().__init__("speed_limit")
        self.declare_parameter("controller_node", "controller_server")
        self.declare_parameter("controller_plugin", "FollowPath")
        self.declare_parameter("smoother_node", "velocity_smoother")
        ctrl = str(self.get_parameter("controller_node").value)
        smoother = str(self.get_parameter("smoother_node").value)
        self.plugin = str(self.get_parameter("controller_plugin").value)
        self.set_ctrl = self.create_client(SetParameters, f"{ctrl}/set_parameters")
        self.get_smoother = self.create_client(GetParameters, f"{smoother}/get_parameters")
        self.set_smoother = self.create_client(SetParameters, f"{smoother}/set_parameters")

        self.wanted: float | None = None     # 効かせたい最高速度（まだ効いていなければ値がある）
        self.base: tuple[list[float], list[float]] | None = None   # velocity_smoother のもとの max_velocity・min_velocity
        self.busy = False
        self.create_subscription(String, "agv/driving_config", self._on_config, LATCHED)
        self.create_timer(RETRY_S, self._apply)

    def _on_config(self, msg: String) -> None:
        limits = parse_driving_limits(parse_json(msg))
        if limits is None:
            self.get_logger().warn(f"最高速度の形が違うので使いません: {msg.data}")
            return
        self.wanted = limits.max_speed
        self._apply()

    def _apply(self) -> None:
        if self.wanted is None or self.busy:
            return
        if not (self.set_ctrl.service_is_ready() and self.get_smoother.service_is_ready() and self.set_smoother.service_is_ready()):
            return   # Nav2 がまだ起動していない（2 秒ごとに見直す）
        self.busy = True
        if self.base is None:
            req = GetParameters.Request(names=["max_velocity", "min_velocity"])
            self.get_smoother.call_async(req).add_done_callback(self._on_base)
            return
        self._set(self.wanted)

    def _on_base(self, future) -> None:
        try:
            values = future.result().values
            base_max, base_min = (list(v.double_array_value) for v in values)
            if len(base_max) != 3 or len(base_min) != 3:
                raise ValueError(f"max_velocity・min_velocity の形が違う: {base_max} {base_min}")
            self.base = (base_max, base_min)
        except Exception as e:  # noqa: BLE001
            self.get_logger().warn(f"velocity_smoother の速さの上限を読めませんでした（読み直します）: {e}")
            self.busy = False
            return
        self._set(self.wanted)

    def _set(self, speed: float) -> None:
        vmax, vmin = nav2_velocity_limits(speed, *self.base)
        ctrl = SetParameters.Request(parameters=[Parameter(f"{self.plugin}.desired_linear_vel", Parameter.Type.DOUBLE, speed).to_parameter_msg()])
        smoother = SetParameters.Request(parameters=[
            Parameter("max_velocity", Parameter.Type.DOUBLE_ARRAY, vmax).to_parameter_msg(),
            Parameter("min_velocity", Parameter.Type.DOUBLE_ARRAY, vmin).to_parameter_msg(),
        ])
        pending = {"ctrl": self.set_ctrl.call_async(ctrl), "smoother": self.set_smoother.call_async(smoother)}
        results: dict[str, bool] = {}

        def done(name):
            def cb(future):
                try:
                    results[name] = all(r.successful for r in future.result().results)
                except Exception:  # noqa: BLE001
                    results[name] = False
                if len(results) == len(pending):
                    self._on_set(speed, results)
            return cb

        for name, future in pending.items():
            future.add_done_callback(done(name))

    def _on_set(self, speed: float, results: dict[str, bool]) -> None:
        self.busy = False
        if all(results.values()):
            if self.wanted == speed:
                self.wanted = None
            self.get_logger().info(f"自律走行の最高速度を {speed} m/s にしました")
        else:
            self.get_logger().warn(f"Nav2 の速さの上限を書き換えられませんでした（{RETRY_S:.0f} 秒後にやり直します）: {results}")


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
