"""WASD で車を動かす（ラズパイの agv_robot コンテナで実行。車体を浮かせて試す）。

    docker exec -it agv_robot bash
    ros2 run agv_main wasd_teleop                    （速さ 0.10 m/s。押している間だけ走る）
    ros2 run agv_main wasd_teleop --speed 0.14

  押している間だけ走る（キーを離すと止まる）:
    W / S   前進 / 後退（後退はラズパイで前進の 65% の速さ。robot.yaml の reverse_scale）
    Q / E   左に曲がりながら前進 / 右に曲がりながら前進     ← 走りながら曲がるときはこっち
    Z / C   左に曲がりながら後退 / 右に曲がりながら後退
    A / D   ハンドルだけ左 / 右（止まっているとき用。走っている途中で使って離すと止まる）
    スペース すぐ止まる        + / -  速さを上げる / 下げる        X  終わる（Ctrl+C でもよい）
  ハンドル（Q E Z C A D 共通）:
    1 回押すと 10% だけ切る（ちょい切り）。押しっぱなしで少しずつ切れていく（最大 60%）。
    Shift を押しながらでいっぱいまで。キーを離すとまっすぐに戻る

キーを離すと止まる。押し始めは 0.6 秒、押しっぱなし（キーのくり返しが始まった後）は 0.15 秒で止まる。
ターミナルは「最後に押したキー」しか繰り返さず、キーを離したことも分からないので、
「W を押しながら A」はできない（A を離すと W も離したことになって止まる）。
走りながら曲がるときは Q / E（曲がりながら前進）を押し、まっすぐに戻すときは W に押しかえる。
（--cruise を付けると、W で走り始めてスペースで止まる「クルーズ式」になる。押していなくても走るので注意）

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
SPEED_MIN, SPEED_MAX = 0.08, 0.5   # robot.yaml の min_speed と同じ（これより遅い指令は車両側で引き上げる）
SPEED_DEFAULT = 0.10
REVERSE_GAIN = 1.0     # 後退は前進のこの倍の速さ（1.0 = 前進と同じ。2026-12-07 に 1.5 から変えた）
STEER_LIMIT = 0.6      # A / D で切れる最大（ハンドルいっぱいの 60%）。Shift で 1.0
STEER_TAP = 0.1        # 1 回押したときに切れる量（ちょい切り）
STEER_UP = 1.25        # 押しっぱなし（くり返し中）に切れていく速さ [1/s]
STEER_DOWN = 2.5       # 離したときに戻る速さ [1/s]
STEER_ONLY_W = 0.5     # 止まっているとき: この回転指令でハンドルいっぱい（serial_bridge が「ハンドルだけ」に変換）


class WasdState:
    """押されたキーと時刻から (v [m/s], ω [rad/s]) を決める。ROS なしでテストできる。"""

    def __init__(self, speed: float = SPEED_DEFAULT, wheelbase: float = 0.257, max_steer_deg: float = 25.0,
                 cruise: bool = False):
        self.speed = speed
        self.cruise = cruise     # False = 押している間だけ走る（初期値）。True = クルーズ式（W で走り始めて、スペースで止まる）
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

    def _steer_key(self, sign: float, full: bool, hold: float, gap: float | None, now: float) -> None:
        """ハンドルを sign の向きに切る（押し始めは 10%、くり返し中は時間に合わせて少しずつ）"""
        limit = 1.0 if full else STEER_LIMIT
        step = STEER_TAP if gap is None else STEER_UP * gap
        if self.steer * sign < 0:
            self.steer = 0.0                          # 反対に切っていたら、まずまっすぐにしてから
        self.steer = sign * min(limit, abs(self.steer) + step)
        self.steer_until = now + hold

    def key(self, ch: str, now: float) -> None:
        c = ch.lower()
        combo = {"q": (1, 1.0), "e": (1, -1.0), "z": (-1, 1.0), "c": (-1, -1.0)}   # 曲がりながら前進 / 後退
        if c in combo:
            hold, gap = self._hold(c, now)
            d, sign = combo[c]
            self.drive_dir = d
            self.drive_until = math.inf if self.cruise else now + hold
            self._steer_key(sign, ch.isupper(), hold, gap, now)
        elif c in ("w", "s") and self.cruise:
            want = 1 if c == "w" else -1
            if self.drive_dir == -want:
                self.drive_dir = 0           # 反対向きに走っていたら、まず止まる（もう一度押すと反対へ）
            else:
                self.drive_dir = want
            self.drive_until = math.inf if self.drive_dir != 0 else 0.0
        elif c in ("w", "s"):
            self.drive_dir = 1 if c == "w" else -1
            self.drive_until = now + self._hold(c, now)[0]
        elif c in ("a", "d"):
            hold, gap = self._hold(c, now)
            self._steer_key(1.0 if c == "a" else -1.0, ch.isupper(), hold, gap, now)
            if not self.cruise and self.drive_dir != 0 and now < self.drive_until:
                self.drive_until = max(self.drive_until, now + hold)   # 走っている間にハンドルを切ったら、走るのも続ける
        elif c == " ":
            self.drive_dir, self.drive_until = 0, 0.0   # 止まる。ハンドルは止めない（A・D で避けられるように）
        elif c in ("+", "="):
            self.speed = min(SPEED_MAX, round(self.speed + SPEED_STEP, 2))
        elif c in ("-", "_"):
            self.speed = max(SPEED_MIN, round(self.speed - SPEED_STEP, 2))
        elif c in ("x", "\x03"):   # \x03 = Ctrl+C（Q は「曲がりながら前進」に使う）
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
        v = self.speed if drive > 0 else -self.speed * REVERSE_GAIN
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
    ap.add_argument("--speed", type=float, default=SPEED_DEFAULT, help="最初の速さ [m/s]（初期値 0.10）")
    ap.add_argument("--cruise", action="store_true", help="クルーズ式（W で走り始め、スペースで止まる。押していなくても走るので注意）")
    ap.add_argument("--topic", default="cmd_vel")
    args, ros_args = ap.parse_known_args(argv)

    import rclpy
    from geometry_msgs.msg import Twist
    from std_msgs.msg import Bool

    rclpy.init(args=ros_args)
    node = rclpy.create_node("wasd_teleop")
    pub = node.create_publisher(Twist, args.topic, 10)
    pub_manual = node.create_publisher(Bool, "manual_drive", 10)   # 人が操縦している合図（狭い所でゆっくり進めるため）
    st = WasdState(speed=max(SPEED_MIN, min(SPEED_MAX, args.speed)), cruise=args.cruise)

    print(__doc__.split("\n\n")[2])
    print("【クルーズ式】W で走り始め、スペースで止まる（押していなくても走るので注意）" if st.cruise
          else "【押している間だけ走る】走りながら曲がるときは Q / E")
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
                pub_manual.publish(Bool(data=True))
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
