"""WASD で車を動かす（ラズパイの agv_robot コンテナで実行。車体を浮かせて試す）。

    docker exec -it agv_robot bash
    ros2 run agv_main wasd_teleop                    （速さ 0.12 m/s）
    ros2 run agv_main wasd_teleop --speed 0.2

    W / S   押している間 前進 / 後退
    A / D   1 回押すと 10% だけ切る（ちょい切り）。押しっぱなしで少しずつ切れていく（最大 60%）。
            Shift+A / Shift+D でいっぱいまで。離すとまっすぐに戻る。
            W・S と一緒に使える。止まっているときはハンドルだけ動く
    スペース 止まる（ハンドルはそのまま A・D で切れる）   + / -  速さを上げる / 下げる   Q  終わる

キーを離すと止まる。押し始めは 0.6 秒、押しっぱなし（キーのくり返しが始まった後）は 0.15 秒で止まる
（ターミナルは押しっぱなしにしてから最初のくり返しまで 0.5 秒くらい空くため）。
ターミナルは「最後に押したキー」しか繰り返さないため、W を押したまま A を押すと W の繰り返しが止まる。
そこで、走っている間に A・D を押すと前進・後退も続く作りにしている。

/cmd_vel（geometry_msgs/Twist）に出す。serial_bridge が受け取り、安全ガードを通して ESP32 へ送る。
Nav2（run_pc1.sh）や Web の手動操縦と同時に使わないこと（指示がぶつかる）。
"""
from __future__ import annotations

import argparse
import math
import select
import sys
import termios
import time
import tty

HOLD_S = 0.6           # 押し始め: キーを離してから止まるまで [s]
REPEAT_HOLD_S = 0.15   # 押しっぱなし（くり返し中）: キーを離してから止まるまで [s]
REPEAT_GAP_S = 0.12    # 同じキーがこの間隔より短く来たら「くり返し中」
RATE_HZ = 20.0         # /cmd_vel を出す回数
SPEED_STEP = 0.02      # + / - で変わる速さ [m/s]
SPEED_MIN, SPEED_MAX = 0.12, 0.5   # 0.12 より遅いと ESC が動き出さない（robot.yaml の min_speed）
STEER_LIMIT = 0.6      # A / D で切れる最大（ハンドルいっぱいの 60%）。Shift で 1.0
STEER_TAP = 0.1        # 1 回押したときに切れる量（ちょい切り）
STEER_UP = 1.25        # 押しっぱなし（くり返し中）に切れていく速さ [1/s]
STEER_DOWN = 2.5       # 離したときに戻る速さ [1/s]
STEER_ONLY_W = 0.5     # 止まっているとき: この回転指令でハンドルいっぱい（serial_bridge が「ハンドルだけ」に変換）


class WasdState:
    """押されたキーと時刻から (v [m/s], ω [rad/s]) を決める。ROS なしでテストできる。"""

    def __init__(self, speed: float = 0.12, wheelbase: float = 0.257, max_steer_deg: float = 25.0):
        self.speed = speed
        self.L = wheelbase
        self.max_steer = math.radians(max_steer_deg)
        self.drive_dir = 0       # +1 前進 / -1 後退 / 0 止まる
        self.drive_until = 0.0
        self.steer_until = 0.0   # この時刻まで A / D が押されている（過ぎたらまっすぐに戻す）
        self.steer = 0.0         # 今のハンドル（-1〜1。+ が左。いっぱいが 1）
        self._t: float | None = None
        self._last_key: dict[str, float] = {}
        self.quit = False

    def _hold(self, c: str, now: float) -> tuple[float, float | None]:
        """(離してから止めるまでの時間, くり返し中なら前回からの間隔 / 押し始めなら None)"""
        prev = self._last_key.get(c)
        self._last_key[c] = now
        if prev is not None and now - prev < REPEAT_GAP_S:
            return REPEAT_HOLD_S, now - prev
        return HOLD_S, None

    def key(self, ch: str, now: float) -> None:
        c = ch.lower()
        if c in ("w", "s"):
            self.drive_dir = 1 if c == "w" else -1
            self.drive_until = now + self._hold(c, now)[0]
        elif c in ("a", "d"):
            hold, gap = self._hold(c, now)
            sign = 1.0 if c == "a" else -1.0
            limit = 1.0 if ch.isupper() else STEER_LIMIT   # Shift でいっぱいまで
            # 押し始め（1 回押し）は 10% だけ。押しっぱなしは時間に合わせて少しずつ
            step = STEER_TAP if gap is None else STEER_UP * gap
            if self.steer * sign < 0:
                self.steer = 0.0                          # 反対に切っていたら、まずまっすぐにしてから
            self.steer = sign * min(limit, abs(self.steer) + step)
            self.steer_until = now + hold
            if self.drive_dir != 0 and now < self.drive_until:
                self.drive_until = max(self.drive_until, now + hold)   # 走っている間にハンドルを切ったら、走るのも続ける
        elif c == " ":
            self.drive_dir, self.drive_until = 0, 0.0   # 止まる。ハンドルは止めない（A・D で避けられるように）
        elif c in ("+", "="):
            self.speed = min(SPEED_MAX, round(self.speed + SPEED_STEP, 2))
        elif c in ("-", "_"):
            self.speed = max(SPEED_MIN, round(self.speed - SPEED_STEP, 2))
        elif c in ("q", "\x03"):   # \x03 = Ctrl+C
            self.stop()
            self.quit = True

    def stop(self) -> None:
        self.drive_dir = 0
        self.drive_until = self.steer_until = 0.0

    def _update_steer(self, now: float) -> None:
        """A / D が離されたら、まっすぐに戻していく（切る量はキーを押したときに決まる）"""
        dt = 0.0 if self._t is None else max(0.0, min(0.2, now - self._t))
        self._t = now
        if now >= self.steer_until and self.steer != 0.0:
            step = STEER_DOWN * dt
            self.steer = 0.0 if abs(self.steer) <= step else self.steer - math.copysign(step, self.steer)

    def twist(self, now: float) -> tuple[float, float]:
        self._update_steer(now)
        drive = self.drive_dir if now < self.drive_until else 0
        if drive == 0:
            return 0.0, STEER_ONLY_W * self.steer
        v = drive * self.speed
        # ハンドルの量 steer（舵角 = steer × max_steer）になる回転。後退でも A = タイヤが左を向くように v の符号ごと掛ける
        w = v * math.tan(self.steer * self.max_steer) / self.L
        return v, w


def _status(st: WasdState, v: float, w: float) -> str:
    move = "前進" if v > 0 else "後退" if v < 0 else "停止"
    pct = int(round(abs(st.steer) * 100))
    steer = f"左 {pct:3d}%" if st.steer > 0.005 else f"右 {pct:3d}%" if st.steer < -0.005 else "まっすぐ"
    return f"\r速さ {st.speed:.2f} m/s | {move:2s} | ハンドル {steer:8s}   "


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="WASD で /cmd_vel を出す")
    ap.add_argument("--speed", type=float, default=SPEED_MIN, help="最初の速さ [m/s]（初期値 0.12）")
    ap.add_argument("--topic", default="cmd_vel")
    args, ros_args = ap.parse_known_args(argv)

    import rclpy
    from geometry_msgs.msg import Twist

    rclpy.init(args=ros_args)
    node = rclpy.create_node("wasd_teleop")
    pub = node.create_publisher(Twist, args.topic, 10)
    st = WasdState(speed=max(SPEED_MIN, min(SPEED_MAX, args.speed)))

    print(__doc__.split("\n\n")[1])
    print("（半角英字で。日本語入力になっていたら「半角/全角」キーで切り替える）\n")

    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    zeros_left = 0
    try:
        tty.setcbreak(fd)
        period = 1.0 / RATE_HZ
        next_t = time.time()
        while not st.quit and rclpy.ok():
            r, _, _ = select.select([sys.stdin], [], [], max(0.0, next_t - time.time()))
            if r:
                for ch in sys.stdin.read(1):
                    st.key(ch, time.time())
                continue
            next_t += period
            now = time.time()
            v, w = st.twist(now)
            moving = v != 0.0 or w != 0.0
            if moving:
                zeros_left = 5          # 止まったあと 0 を 5 回だけ出して、あとは黙る（他の指示の邪魔をしない）
            if moving or zeros_left > 0:
                m = Twist()
                m.linear.x, m.angular.z = v, w
                pub.publish(m)
                if not moving:
                    zeros_left -= 1
            sys.stdout.write(_status(st, v, w))
            sys.stdout.flush()
    finally:
        for _ in range(3):
            pub.publish(Twist())       # 終わるときは必ず止める
            time.sleep(0.02)
        termios.tcsetattr(fd, termios.TCSADRAIN, old)
        print("\n終わりました（停止を送りました）")
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
