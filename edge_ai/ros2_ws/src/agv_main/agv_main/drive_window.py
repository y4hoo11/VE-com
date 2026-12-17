"""ウィンドウで車を動かす（PC1 の ve_con_ros2 コンテナで実行。RViz と同じように Windows に窓が出る）。

    docker exec -it ve_con_ros2 bash
    ros2 run agv_main drive_window                   （速さ 0.10 m/s）
    ros2 run agv_main drive_window --speed 0.14

ターミナルの WASD（wasd_teleop）と違い、ウィンドウは「押した」「離した」が正確に分かるので、
W + A の同時押しができる。押している間だけ走る（離すと止まる）。

    W / ↑     前進（押している間だけ）        S / ↓  後退（前進と同じ速さ。robot.yaml の reverse_scale）
    A / ←     ハンドル左                      D / →  ハンドル右
              押した瞬間に 10%、押している間に少しずつ切れる（最大 60%）。Shift を押しながらでいっぱいまで。
              離すとまっすぐに戻る（走るのはそのまま）
    スペース  止まる（W・S を一度離して押し直すまで止まったまま）
    + / -     速さを上げる / 下げる          Esc    終わる

ウィンドウから離れる（別のウィンドウをクリックする）と止まる。
/cmd_vel を出し、Zenoh でラズパイの serial_bridge に届く。ラズパイの安全ガードはいつでも効いている
（障害物で止まる・指令が 0.5 秒途切れたら止まる）。Nav2（run_pc1.sh）や Web の手動操縦と同時に使わないこと。
"""
from __future__ import annotations

import argparse
import json
import math
import threading
import time

from .wasd_teleop import (REVERSE_GAIN, SPEED_DEFAULT, SPEED_MAX, SPEED_MIN, SPEED_STEP, STEER_DOWN,
                          STEER_LIMIT, STEER_ONLY_W, STEER_TAP, STEER_UP)

RATE_HZ = 20.0
RELEASE_DELAY_MS = 40   # X11 は押しっぱなしのとき「離した→押した」を繰り返し送るので、少し待って本当に離したか確かめる
KEYMAP = {"w": "w", "up": "w", "s": "s", "down": "s", "a": "a", "left": "a", "d": "d", "right": "d",
          "shift_l": "shift", "shift_r": "shift"}


class DriveKeys:
    """押されているキーの集まりから (v [m/s], ω [rad/s]) を決める。tkinter なしでテストできる。"""

    def __init__(self, speed: float = SPEED_DEFAULT, wheelbase: float = 0.257, max_steer_deg: float = 25.0):
        self.speed = speed
        self.L = wheelbase
        self.max_steer = math.radians(max_steer_deg)
        self.pressed: set[str] = set()
        self.order: list[str] = []      # A / D の押した順（両方押したら後のほう）
        self.held_stop = False          # スペースで止めた（W・S を押し直すまで止まったまま）
        self.steer = 0.0                # -1〜1（+ が左）
        self._t: float | None = None

    def press(self, key: str, now: float) -> None:
        if key in self.pressed:
            return
        self.pressed.add(key)
        if key in ("w", "s"):
            self.held_stop = False
        if key in ("a", "d"):
            self.order = [k for k in self.order if k != key] + [key]
            sign = 1.0 if key == "a" else -1.0
            if self.steer * sign < 0:
                self.steer = 0.0                      # 反対に切っていたら、まずまっすぐにしてから
            self.steer = sign * min(self._limit(), abs(self.steer) + STEER_TAP)   # 押した瞬間にちょい切り

    def release(self, key: str, now: float) -> None:
        self.pressed.discard(key)
        self.order = [k for k in self.order if k != key]

    def release_all(self) -> None:
        self.pressed.clear()
        self.order.clear()

    def space(self) -> None:
        self.held_stop = True

    def change_speed(self, sign: int) -> None:
        self.speed = round(max(SPEED_MIN, min(SPEED_MAX, self.speed + sign * SPEED_STEP)), 2)

    def _limit(self) -> float:
        return 1.0 if "shift" in self.pressed else STEER_LIMIT

    def drive_dir(self) -> int:
        if self.held_stop:
            return 0
        w, s = "w" in self.pressed, "s" in self.pressed
        return 1 if w and not s else -1 if s and not w else 0

    def twist(self, now: float) -> tuple[float, float]:
        dt = 0.0 if self._t is None else max(0.0, min(0.2, now - self._t))
        self._t = now
        steer_key = self.order[-1] if self.order else None
        if steer_key:
            target = (1.0 if steer_key == "a" else -1.0) * self._limit()
            rate = STEER_UP if abs(target) > abs(self.steer) and target * self.steer >= 0 else STEER_DOWN
        else:
            target, rate = 0.0, STEER_DOWN
        d, step = target - self.steer, rate * dt
        self.steer = target if abs(d) <= step else self.steer + math.copysign(step, d)
        drive = self.drive_dir()
        if drive == 0:
            return 0.0, STEER_ONLY_W * self.steer
        v = self.speed if drive > 0 else -self.speed * REVERSE_GAIN
        return v, v * math.tan(self.steer * self.max_steer) / self.L


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="ウィンドウで /cmd_vel を出す（W + A の同時押しができる）")
    ap.add_argument("--speed", type=float, default=SPEED_DEFAULT, help="最初の速さ [m/s]（初期値 0.10）")
    ap.add_argument("--topic", default="cmd_vel")
    args, ros_args = ap.parse_known_args(argv)

    import tkinter as tk

    import rclpy
    from geometry_msgs.msg import Twist
    from std_msgs.msg import Bool, String

    rclpy.init(args=ros_args)
    node = rclpy.create_node("drive_window")
    pub = node.create_publisher(Twist, args.topic, 10)
    pub_manual = node.create_publisher(Bool, "manual_drive", 10)   # 人が操縦している合図（狭い所でゆっくり進めるため）
    info = {"safety": None, "robot": None, "safety_t": 0.0, "robot_t": 0.0}

    def on_safety(m):
        try:
            info["safety"], info["safety_t"] = json.loads(m.data), time.time()
        except ValueError:
            pass

    def on_robot(m):
        try:
            info["robot"], info["robot_t"] = json.loads(m.data), time.time()
        except ValueError:
            pass

    node.create_subscription(String, "agv/safety", on_safety, 10)
    node.create_subscription(String, "agv/robot_info", on_robot, 10)
    threading.Thread(target=rclpy.spin, args=(node,), daemon=True).start()

    st = DriveKeys(speed=max(SPEED_MIN, min(SPEED_MAX, args.speed)))
    state = {"zeros_left": 0, "focus": False}
    pending: dict[str, str] = {}

    root = tk.Tk()
    root.title("AGV 手動操縦（押している間だけ走る）")
    root.geometry("560x400")
    font = ("Noto Sans CJK JP", 12)
    big = ("Noto Sans CJK JP", 20, "bold")
    tk.Label(root, text=__doc__.split("\n\n")[3], justify="left", font=("Noto Sans CJK JP", 10)).pack(anchor="w", padx=10, pady=6)
    lbl_focus = tk.Label(root, text="", font=font, fg="#c00")
    lbl_focus.pack(anchor="w", padx=10)
    lbl_move = tk.Label(root, text="", font=big)
    lbl_move.pack(anchor="w", padx=10)
    canvas = tk.Canvas(root, width=520, height=28, bg="#eee", highlightthickness=0)
    canvas.pack(padx=10, pady=4)
    lbl_speed = tk.Label(root, text="", font=font)
    lbl_speed.pack(anchor="w", padx=10)
    lbl_safety = tk.Label(root, text="", font=font)
    lbl_safety.pack(anchor="w", padx=10)
    lbl_robot = tk.Label(root, text="", font=("Noto Sans CJK JP", 10), fg="#555")
    lbl_robot.pack(anchor="w", padx=10)

    def norm(event) -> str:
        return KEYMAP.get(event.keysym.lower(), event.keysym.lower())

    def on_press(event):
        k = norm(event)
        if k in pending:                       # 押しっぱなしのくり返し（離した→押した）なので無視
            root.after_cancel(pending.pop(k))
            return
        if k in ("w", "s", "a", "d", "shift"):
            st.press(k, time.time())
        elif k == "space":
            st.space()
        elif k in ("plus", "equal", "kp_add"):
            st.change_speed(+1)
        elif k in ("minus", "kp_subtract"):
            st.change_speed(-1)
        elif k == "escape":
            close()

    def on_release(event):
        k = norm(event)
        if k not in ("w", "s", "a", "d", "shift"):
            return

        def really_released():
            pending.pop(k, None)
            st.release(k, time.time())
        pending[k] = root.after(RELEASE_DELAY_MS, really_released)

    def on_focus(flag: bool):
        state["focus"] = flag
        if not flag:                           # 別のウィンドウに移ったら止める
            for aid in pending.values():
                root.after_cancel(aid)
            pending.clear()
            st.release_all()

    def tick():
        now = time.time()
        v, w = st.twist(now)
        moving = v != 0.0 or w != 0.0
        if moving:
            state["zeros_left"] = 5            # 止まったあと 0 を 5 回だけ出して、あとは黙る（他の指示の邪魔をしない）
        if moving or state["zeros_left"] > 0:
            m = Twist()
            m.linear.x, m.angular.z = v, w
            pub.publish(m)
            pub_manual.publish(Bool(data=True))
            if not moving:
                state["zeros_left"] -= 1
        # 表示
        lbl_focus.config(text="" if state["focus"] else "▶ このウィンドウをクリックしてから操作してね（今は止まっています）")
        move = "前進" if v > 0 else "後退" if v < 0 else ("停止（スペース）" if st.held_stop else "停止")
        lbl_move.config(text=move, fg="#06c" if v > 0 else "#c60" if v < 0 else "#333")
        canvas.delete("all")
        canvas.create_line(260, 0, 260, 28, fill="#999")
        x = 260 - st.steer * 250                # 左が +
        canvas.create_rectangle(min(x, 260), 4, max(x, 260), 24, fill="#4a8", width=0)
        pct = int(round(abs(st.steer) * 100))
        canvas.create_text(260, 14, text=("左 " if st.steer > 0.005 else "右 " if st.steer < -0.005 else "") + f"{pct}%")
        back = "" if REVERSE_GAIN == 1.0 else f"（後退 {st.speed * REVERSE_GAIN:.2f}）"
        lbl_speed.config(text=f"速さ {st.speed:.2f} m/s{back}   + / - で変える（前進・後退とも）")
        s = info["safety"]
        if s and now - info["safety_t"] < 3.0:
            reason = f"  {s.get('reason')}" if s.get("reason") else ""
            lbl_safety.config(text=f"安全ガード: {s.get('state')}{reason}",
                              fg="#c00" if s.get("state") not in ("CLEAR", "SLOW", "NO_COMMAND") else "#060")
        else:
            lbl_safety.config(text="安全ガード: ラズパイから届いていない（Zenoh・start_robot.sh を確認）", fg="#c00")
        r = info["robot"]
        if r and now - info["robot_t"] < 3.0:
            line = f"ESP32 {'OK' if r.get('esp32') else 'NG'}  LiDAR {r.get('lidarHz')}Hz  {r.get('fw', '')}"
            ac = r.get("autocal")
            if ac:   # 走りながらの自動補正（ラズパイの autocal）
                steer = f"{ac['maxSteerDeg']}°" if ac.get("maxSteerDeg") else "まだ"
                line += (f"\n自動補正: 速さ 前×{ac['speedScaleFwd']} 後×{ac['speedScaleRev']}  舵角 {steer}"
                         f"  LiDAR の重ね合わせ {'-' if ac.get('laserOk') is None else int(ac['laserOk'] * 100)}%"
                         + ("" if ac.get("imuSignOk", True) else "  ⚠ ジャイロの向きが逆"))
            lbl_robot.config(text=line, justify="left")
        root.after(int(1000 / RATE_HZ), tick)

    def close():
        for _ in range(3):
            pub.publish(Twist())               # 終わるときは必ず止める
            time.sleep(0.02)
        root.destroy()

    root.bind("<KeyPress>", on_press)
    root.bind("<KeyRelease>", on_release)
    root.bind("<FocusIn>", lambda e: on_focus(True))
    root.bind("<FocusOut>", lambda e: on_focus(False))
    root.protocol("WM_DELETE_WINDOW", close)
    root.after(100, tick)
    try:
        root.mainloop()
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
