"""mission（タスクの進め方）のテスト。Nav2 の代わりに「言われた通りに動くふりをする」偽物を使う。

    cd edge_ai/ros2_ws/src/agv_navigation
    python3 -m pytest test -q        （agv_main も同じワークスペースにあること）
"""
from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent / "agv_main"))

from agv_navigation import check_waypoints  # noqa: E402
from agv_navigation.mission import (CHARGING, ERROR, IDLE, NAV_ACTIVE, NAV_CANCELED, NAV_FAILED, NAV_PENDING,  # noqa: E402
                                    NAV_SUCCEEDED, OFFLINE, RUNNING, MissionLogic)
from agv_navigation.waypoints import MapWaypoints, Pose2D, WaypointBook, parse_pose  # noqa: E402

WAYPOINTS = ROOT / "config" / "waypoints" / "demo_map.yaml"
CFG = {
    "tasks": {"wait_mode": "timer", "load_wait_s": 1.0, "unload_wait_s": 1.0, "return_home_after_task": False,
              "home_waypoint": "Home", "progress_publish_s": 2.0},
    "nav": {"retries": 1, "retry_delay_s": 1.0, "blocked_report_s": 15.0, "fail_after_blocked_s": 60.0},
}


class FakeNav:
    def __init__(self):
        self.state = "IDLE"
        self.distance_remaining = None
        self.goals = []
        self.cancels = 0

    def go(self, pose, name=""):
        self.goals.append((pose, name))
        self.state = NAV_PENDING
        self.distance_remaining = None

    def cancel(self):
        self.cancels += 1
        if self.state in (NAV_PENDING, NAV_ACTIVE):
            self.state = NAV_CANCELED


class TestMission(unittest.TestCase):
    def setUp(self):
        self.wps = WaypointBook(WAYPOINTS)
        self.nav = FakeNav()
        self.tasks, self.events = [], []
        self.cmds = []
        self.m = MissionLogic(CFG, self.wps, self.nav, self.tasks.append, self.events.append,
                              publish_cmd=lambda v, w: self.cmds.append((v, w)))
        self.m.online = True
        self.m.pose = Pose2D(-4.0, -4.0, 0.0)
        self.t = 1000.0

    def tick(self, dt=0.1, n=1):
        for _ in range(n):
            self.t += dt
            self.m.tick(self.t)

    def arrive(self):
        self.nav.state = NAV_ACTIVE
        self.nav.distance_remaining = 3.0
        self.tick()
        self.nav.state = NAV_SUCCEEDED
        self.tick()

    def test_waypoints(self):
        self.assertIsNotNone(self.wps.find("dock-a"))
        self.assertEqual(self.wps.find("1").name, "Station-1")
        p = parse_pose("1.5,-2.0,90", self.wps)
        self.assertAlmostEqual(p.theta, math.pi / 2)

    def test_full_task(self):
        self.m.handle_command({"type": "TASK_ASSIGN", "taskId": "t1", "taskTitle": "テスト",
                               "startLocation": "Dock-A", "targetLocation": "Station-1"}, self.t)
        self.tick()
        self.assertEqual(self.tasks[-1]["phase"], "TO_START")
        self.tick()
        self.assertEqual(self.nav.goals[-1][1], "Dock-A")
        self.assertEqual(self.m.status(), RUNNING)
        self.arrive()
        self.assertEqual(self.tasks[-1]["phase"], "LOADING")
        self.tick(0.5, 3)                      # 1 秒待ち
        self.assertEqual(self.tasks[-1]["phase"], "TO_TARGET")
        self.tick()
        self.assertEqual(self.nav.goals[-1][1], "Station-1")
        self.arrive()
        self.tick(0.5, 3)
        self.assertEqual(self.tasks[-1]["status"], "COMPLETED")
        self.assertEqual(self.tasks[-1]["progress"], 100)
        self.m.pose = Pose2D(-4.0, -4.0, 0.0)
        self.assertEqual(self.m.status(), CHARGING)   # Home は充電器
        self.m.pose = Pose2D(0.0, 0.0, 0.0)
        self.assertEqual(self.m.status(), IDLE)

    def test_estop_cancels_and_resumes(self):
        self.m.handle_command({"type": "GOTO", "target": "Station-2"}, self.t)
        self.tick(n=2)
        self.nav.state = NAV_ACTIVE
        self.m.handle_command({"action": "EMERGENCY_STOP"}, self.t)
        self.assertEqual(self.nav.cancels, 1)
        self.tick(n=3)
        self.assertEqual(len(self.nav.goals), 1)        # 止まっている間はゴールを出さない
        self.assertEqual(self.m.status(), ERROR)
        self.m.handle_command({"action": "CLEAR_EMERGENCY"}, self.t)
        self.tick()
        self.assertEqual(len(self.nav.goals), 2)        # 同じ地点へ出し直す
        self.assertEqual(self.nav.goals[-1][1], "Station-2")

    def test_retry_then_fail(self):
        self.m.handle_command({"type": "TASK_ASSIGN", "taskId": "t2", "targetLocation": "Station-3"}, self.t)
        self.tick(n=2)
        self.nav.state = NAV_FAILED
        self.tick()                                     # 1 回目の失敗 → 1 秒後にやり直し
        self.tick(0.5, 3)
        self.assertEqual(len(self.nav.goals), 2)
        self.nav.state = NAV_FAILED
        self.tick()
        self.assertEqual(self.tasks[-1]["status"], "FAILED")

    def test_blocked(self):
        self.m.handle_command({"type": "GOTO", "target": "Station-3"}, self.t)
        self.tick(n=2)
        self.nav.state = NAV_ACTIVE
        self.nav.distance_remaining = 5.0
        self.tick()
        self.tick(1.0, 16)                              # 16 秒進まない
        self.assertEqual(self.events[-1]["code"], "BLOCKED")
        self.assertEqual(self.m.status(), ERROR)
        self.nav.distance_remaining = 4.0               # 進んだら解除
        self.tick()
        self.assertNotEqual(self.m.status(), ERROR)

    def test_offline_and_lost_hold(self):
        self.m.handle_command({"type": "GOTO", "target": "A13"}, self.t)
        self.m.online = False
        self.tick(n=3)
        self.assertEqual(self.nav.goals, [])
        self.assertEqual(self.m.status(), OFFLINE)
        self.m.online = True
        self.m.lost = True
        self.tick(n=2)
        self.assertEqual(self.nav.goals, [])
        self.m.lost = False
        self.tick()
        self.assertEqual(len(self.nav.goals), 1)

    def test_goto_xy_heading_from_current(self):
        self.m.handle_command({"type": "GOTO", "x": -4.0, "y": 0.0}, self.t)
        self.tick(n=2)
        goal = self.nav.goals[-1][0]
        self.assertAlmostEqual(goal.theta, math.pi / 2, places=6)   # 今いる (-4,-4) から真上へ

    def test_cancel_and_duplicate(self):
        msg = {"type": "TASK_ASSIGN", "taskId": "t3", "targetLocation": "Dock-B"}
        self.m.handle_command(msg, self.t)
        self.m.handle_command(msg, self.t)              # 二重に届いても1件
        self.tick(n=2)
        self.assertEqual(len(self.m.tasks.queue), 0)
        self.m.handle_command({"action": "CANCEL_TASK"}, self.t)
        self.assertEqual(self.tasks[-1]["status"], "CANCELLED")
        self.assertGreaterEqual(self.nav.cancels, 1)

    def test_unknown_location(self):
        self.m.handle_command({"type": "TASK_ASSIGN", "taskId": "t4", "targetLocation": "どこか"}, self.t)
        self.assertEqual(self.tasks[-1]["status"], "FAILED")

    def test_set_pose_returns_action(self):
        todo = self.m.handle_command({"action": "SET_POSE", "x": 1.0, "y": 2.0, "theta": 0.5}, self.t)
        self.assertAlmostEqual(todo["set_pose"].y, 2.0)
        self.assertTrue(self.m.handle_command({"action": "GLOBAL_LOCALIZE"}, self.t)["global_localize"])

    # ---- 手動操縦（MANUAL_DRIVE）----
    def drive(self, linear, angular):
        self.m.handle_command({"action": "MANUAL_DRIVE", "linear": linear, "angular": angular}, self.t)

    def hold(self, linear, angular, seconds):
        """Web と同じように、キーを押している間 0.2 秒ごとに送る（mission_manager は 0.1 秒ごとに tick）"""
        for _ in range(int(round(seconds / 0.2))):
            self.drive(linear, angular)
            self.tick(0.1, 2)

    @staticmethod
    def steer_of(v, w):
        """/cmd_vel から実際のハンドル（-1〜1、+ が左）に直す（serial_bridge と同じ計算）"""
        if abs(v) < 1e-6:
            return w / 0.5
        return math.degrees(math.atan(w * 0.257 / v)) / 25.0

    def test_manual_drive_clamps_and_publishes(self):
        self.drive(1.0, -5.0)                           # 速さは 0.2 m/s に抑える。ハンドルは押した瞬間 10% だけ
        self.tick()
        v, w = self.cmds[-1]
        self.assertAlmostEqual(v, 0.2)
        self.assertAlmostEqual(self.steer_of(v, w), -0.1, places=3)
        self.assertEqual(self.m.summary()["mode"], "MANUAL")
        self.drive(0.0, 0.0)                            # キーを離した → 0 を送って終わり
        self.assertEqual(self.cmds[-1], (0.0, 0.0))
        n = len(self.cmds)
        self.tick(n=3)
        self.assertEqual(len(self.cmds), n)             # 終わったら何も出さない（Nav2 の邪魔をしない）
        self.assertEqual(self.m.summary()["mode"], "IDLE")

    def test_manual_steer_ramps_like_drive_window(self):
        """Web の W + A: いきなり全開にせず、少しずつ切れて 60% で止まる。A を離すと少しずつ戻る（走るのはそのまま）"""
        self.hold(0.2, 0.8, 0.2)
        first = self.steer_of(*self.cmds[-1])
        self.assertGreater(first, 0.0)
        self.assertLess(first, 0.4)                     # 0.2 秒ではまだ少し
        steers = []
        for _ in range(10):
            self.hold(0.2, 0.8, 0.2)
            steers.append(self.steer_of(*self.cmds[-1]))
        self.assertEqual(steers, sorted(steers))        # 減らない
        self.assertAlmostEqual(steers[-1], 0.6, places=3)   # 最大 60%
        self.assertTrue(all(abs(v - 0.2) < 1e-9 for v, _ in self.cmds))
        self.hold(0.2, 0.0, 0.2)                        # A を離す
        mid = self.steer_of(*self.cmds[-1])
        self.assertGreater(mid, 0.0)
        self.assertLess(mid, 0.6)
        self.hold(0.2, 0.0, 0.4)
        self.assertAlmostEqual(self.cmds[-1][1], 0.0)   # まっすぐに戻った
        self.assertAlmostEqual(self.cmds[-1][0], 0.2)   # 走るのは続く

    def test_manual_reverse_left_is_tires_left(self):
        """後退しながら A: drive_window と同じく、タイヤが左"""
        self.hold(-0.2, 0.8, 0.6)
        v, w = self.cmds[-1]
        self.assertAlmostEqual(v, -0.2)
        self.assertGreater(self.steer_of(v, w), 0.0)

    def test_manual_steer_only_while_stopped(self):
        """A だけ: 止まったままハンドルだけ切る（いきなり全開にしない）"""
        self.hold(0.0, 0.8, 0.2)
        v, w = self.cmds[-1]
        self.assertEqual(v, 0.0)
        self.assertGreater(self.steer_of(v, w), 0.0)
        self.assertLess(self.steer_of(v, w), 0.4)

    def test_manual_switch_side_starts_from_straight(self):
        """左に切っている途中で D: いったんまっすぐにしてから右へ（drive_window と同じ）"""
        self.hold(0.2, 0.8, 1.0)
        self.drive(0.2, -0.8)
        self.tick()
        st = self.steer_of(*self.cmds[-1])
        self.assertLess(st, 0.0)                        # もう右
        self.assertGreater(st, -0.3)                    # 左 60% から一気に右へ振らない（10% ＋ 0.1 秒ぶん）

    def test_manual_speed_follows_web_level(self):
        """Web の「低速」0.12 はそのまま、0.3 は上限の 0.2 に抑える"""
        self.hold(0.12, 0.0, 0.2)
        self.assertAlmostEqual(self.cmds[-1][0], 0.12)
        self.hold(0.3, 0.0, 0.2)
        self.assertAlmostEqual(self.cmds[-1][0], 0.2)

    def test_manual_drive_timeout(self):
        self.drive(0.2, 0.0)
        self.tick(0.1, 4)                               # 0.4 秒: まだ続く
        self.assertEqual(self.cmds[-1], (0.2, 0.0))
        self.tick(0.1, 2)                               # 0.6 秒: Web から途切れた → 止める
        self.assertEqual(self.cmds[-1], (0.0, 0.0))
        self.assertFalse(self.m.manual)

    def test_manual_drive_ignored_during_task_and_estop(self):
        self.m.handle_command({"type": "GOTO", "target": "A13"}, self.t)
        self.drive(0.2, 0.0)
        self.tick()
        self.assertEqual(self.cmds, [])
        self.assertFalse(self.m.manual)
        self.m.handle_command({"action": "CANCEL_TASK"}, self.t)
        self.m.handle_command({"action": "EMERGENCY_STOP"}, self.t)
        self.drive(0.2, 0.0)
        self.tick()
        self.assertEqual(self.cmds, [])

    def test_task_arrival_ends_manual(self):
        self.drive(0.2, 0.3)
        self.tick()
        self.m.handle_command({"type": "GOTO", "target": "A13"}, self.t)
        self.tick()
        self.assertEqual(self.cmds[-1], (0.0, 0.0))
        self.assertFalse(self.m.manual)
        self.tick()
        self.assertEqual(self.nav.goals[-1][1], "A13")

    def test_manual_estop_stops(self):
        self.drive(0.2, 0.0)
        self.tick()
        self.m.handle_command({"action": "EMERGENCY_STOP"}, self.t)
        self.assertEqual(self.cmds[-1], (0.0, 0.0))
        self.assertFalse(self.m.manual)

    # ---- paused・GOTO の結果 ----
    def test_paused_in_summary(self):
        self.assertFalse(self.m.summary()["paused"])
        self.m.handle_command({"action": "PAUSE"}, self.t)
        self.tick()
        self.assertTrue(self.m.summary()["paused"])     # タスクが無くても一時停止中と分かる
        self.m.handle_command({"action": "RESUME"}, self.t)
        self.assertFalse(self.m.summary()["paused"])

    def test_goto_unknown_reports_failed(self):
        self.m.handle_command({"type": "GOTO", "target": "どこか"}, self.t)
        d = self.tasks[-1]
        self.assertEqual((d["taskId"], d["command"], d["status"], d["goal"]), (None, "GOTO", "FAILED", "どこか"))

    def test_goto_progress_and_failure_reported(self):
        self.m.handle_command({"type": "GOTO", "target": "Station-3"}, self.t)
        self.tick()
        self.assertEqual(self.tasks[-1]["status"], "IN_PROGRESS")
        self.assertEqual(self.tasks[-1]["command"], "GOTO")
        self.tick()
        self.nav.state = NAV_FAILED
        self.tick()
        self.tick(0.5, 3)
        self.nav.state = NAV_FAILED
        self.tick()
        d = self.tasks[-1]
        self.assertEqual((d["taskId"], d["status"], d["goal"]), (None, "FAILED", "Station-3"))

    def test_return_home_after_task_swaps_waypoints_before_looking_up_home(self):
        # MAP-106：タスクのあとに自分で Home へ戻るときも、入れ替え待ちの地点の一覧に先に入れ替えてから Home を引く
        self.m.tcfg = {**self.m.tcfg, "return_home_after_task": True}
        moved = WaypointBook.from_dict({"waypoints": [{"name": "Home", "x": 1.0, "y": 1.0, "theta_deg": 0}]})
        self.m.before_place_lookup = lambda: setattr(self.m, "waypoints", moved)
        self.m.handle_command({"type": "TASK_ASSIGN", "taskId": "t1", "targetLocation": "Station-1"}, self.t)
        self.tick(n=2)
        self.arrive()
        self.tick(0.5, 3)                      # 荷降ろしが終わって、Home へ戻る
        self.tick()
        pose, name = self.nav.goals[-1]
        self.assertEqual((name, pose.x, pose.y), ("Home", 1.0, 1.0))

    def test_return_home_completed_reported(self):
        self.m.pose = Pose2D(0.0, 0.0, 0.0)
        self.m.handle_command({"type": "RETURN_HOME"}, self.t)
        self.tick(n=2)
        self.arrive()
        d = self.tasks[-1]
        self.assertEqual((d["command"], d["status"], d["goal"]), ("RETURN_HOME", "COMPLETED", "Home"))

    def test_web_task_has_no_command_field(self):
        self.m.handle_command({"type": "TASK_ASSIGN", "taskId": "t9", "targetLocation": "Dock-B"}, self.t)
        self.tick()
        self.assertNotIn("command", self.tasks[-1])


def _sent(map_id, names_xy, revision=1):
    """運行管理システムが送る地点の一覧（mqttWaypointPublisher の形）"""
    return {"mapId": map_id, "revision": revision,
            "waypoints": [{"name": n, "x": x, "y": y, "theta_deg": 0, "aliases": [], "charger": False} for n, x, y in names_xy]}


class TestMapWaypoints(unittest.TestCase):
    """地図ごとの地点（MAP-053〜055）。届いた一覧 → 地図のためのファイル → 無し、の順に使う"""

    def setUp(self):
        self.files = {"warehouse_a": str(ROOT / "config" / "waypoints" / "warehouse_a.yaml")}
        self.mw = MapWaypoints(self.files.get)

    def names(self, book):
        return [w.name for w in book.items]

    def test_without_list_uses_map_file(self):
        book, _ = self.mw.book_for("warehouse_a")
        self.assertEqual(self.names(book), self.names(WaypointBook(self.files["warehouse_a"])))

    def test_map_without_file_has_no_waypoints(self):
        # admin_b1 には地図のための地点のファイルが無い（MAP-021 と同じ）
        book, _ = self.mw.book_for("admin_b1")
        self.assertEqual(book.items, [])

    def test_stopped_vehicle_swaps_right_away_and_uses_new_waypoint(self):
        # MAP-053
        self.mw.book_for("warehouse_a")
        self.mw.receive(_sent("warehouse_a", [("Home", 0, 0), ("Dock-A", 1, 1), ("Dock-C", 3.0, 1.5)]))
        book, _ = self.mw.swap_if_stopped("warehouse_a", busy=False)
        dock_c = book.find("Dock-C")
        self.assertEqual((dock_c.x, dock_c.y), (3.0, 1.5))
        self.assertFalse(self.mw.waiting("warehouse_a"))

    def test_busy_vehicle_keeps_old_waypoints_until_stopped(self):
        # MAP-054（タスクの実行中・地点への移動の途中）
        self.mw.book_for("warehouse_a")
        self.mw.receive(_sent("warehouse_a", [("Home", 0, 0), ("Dock-A", 1, 1), ("Dock-C", 3.0, 1.5)]))
        self.assertIsNone(self.mw.swap_if_stopped("warehouse_a", busy=True))
        self.assertTrue(self.mw.waiting("warehouse_a"))
        book, _ = self.mw.swap_if_stopped("warehouse_a", busy=False)
        self.assertIsNotNone(book.find("Dock-C"))

    def test_order_with_place_name_swaps_first_even_when_busy(self):
        # MAP-106（地点への移動の途中に、地点名を使う命令が届く）
        self.mw.book_for("warehouse_a")
        self.mw.receive(_sent("warehouse_a", [("Home", 0, 0), ("Dock-A", 1, 1), ("Dock-C", 3.0, 1.5)]))
        self.assertIsNone(self.mw.swap_if_stopped("warehouse_a", busy=True))
        book, _ = self.mw.swap_before_order("warehouse_a")
        dock_c = book.find("Dock-C")
        self.assertEqual((dock_c.x, dock_c.y), (3.0, 1.5))
        self.assertFalse(self.mw.waiting("warehouse_a"))
        self.assertIsNone(self.mw.swap_before_order("warehouse_a"))   # 入れ替え待ちが無ければ、何もしない

    def test_list_for_other_map_is_kept_and_used_after_switching(self):
        # MAP-055
        self.mw.book_for("warehouse_a")
        self.mw.receive(_sent("demo_map", [("Dock-A", 0.5, 2.0)]))
        self.assertIsNone(self.mw.swap_if_stopped("warehouse_a", busy=False))   # 使っている地図は変わらない
        book, _ = self.mw.book_for("demo_map")
        dock_a = book.find("Dock-A")
        self.assertEqual((dock_a.x, dock_a.y), (0.5, 2.0))
        wa, _ = self.mw.book_for("warehouse_a")
        self.assertNotEqual((wa.find("Dock-A").x, wa.find("Dock-A").y), (0.5, 2.0))

    def test_broken_list_is_ignored_without_crashing(self):
        self.mw.receive(_sent("warehouse_a", [("Dock-C", 3.0, 1.5)], revision=5))
        for bad in ({"mapId": "warehouse_a", "waypoints": [{"name": "X"}]},
                    {"mapId": "warehouse_a", "waypoints": [None]},
                    {"mapId": "warehouse_a", "waypoints": ["Home"]},
                    {"mapId": "warehouse_a", "waypoints": [{"name": "X", "x": 0, "y": 0, "aliases": "入荷口A"}]},
                    {"waypoints": []}):
            self.assertEqual(self.mw.receive(bad)[0], "bad")
        book, _ = self.mw.book_for("warehouse_a")
        self.assertEqual(self.names(book), ["Dock-C"])

    def test_same_revision_again_is_not_swapped_again(self):
        # つなぎ直すと、同じ版が届き直す。入れ替え待ちにしない
        self.mw.receive(_sent("warehouse_a", [("Dock-C", 3.0, 1.5)], revision=5))
        self.mw.book_for("warehouse_a")
        self.assertEqual(self.mw.receive(_sent("warehouse_a", [("Dock-C", 3.0, 1.5)], revision=5))[0], "same")
        self.assertFalse(self.mw.waiting("warehouse_a"))

    def test_same_revision_with_different_contents_is_used(self):
        # DB を作り直して版が 1 から数え直すと、前と同じ版で中身の違う一覧が届くことがある
        self.mw.receive(_sent("warehouse_a", [("Dock-C", 3.0, 1.5)], revision=1))
        self.mw.book_for("warehouse_a")
        self.assertEqual(self.mw.receive(_sent("warehouse_a", [("Dock-D", 1.0, 1.0)], revision=1))[0], "new")
        book, _ = self.mw.book_for("warehouse_a")
        self.assertEqual(self.names(book), ["Dock-D"])

    def test_smaller_revision_is_used(self):
        # 運行管理システムの DB を作り直すと、版は 1 から数え直す
        self.mw.receive(_sent("warehouse_a", [("Dock-C", 3.0, 1.5)], revision=5))
        self.assertEqual(self.mw.receive(_sent("warehouse_a", [("Dock-D", 1.0, 1.0)], revision=1))[0], "new")
        book, _ = self.mw.book_for("warehouse_a")
        self.assertEqual(self.names(book), ["Dock-D"])

    def test_home_from_received_list_gives_start_pose(self):
        # demo_map でも、管理者が地図の画面で Home を足せば、届いた一覧の Home から始められる
        self.mw.receive(_sent("demo_map", [("Home", -4.0, -4.0)]))
        book, _ = self.mw.book_for("demo_map")
        p = parse_pose("Home", book)
        self.assertEqual((p.x, p.y), (-4.0, -4.0))


class TestCheckWaypoints(unittest.TestCase):
    def test_demo_map_ok(self):
        self.assertEqual(check_waypoints.main(["--map", str(ROOT / "maps" / "demo_map.yaml"),
                                               "--waypoints", str(WAYPOINTS)]), 0)

    def test_map_without_own_file_has_no_waypoints(self):
        # 車両と同じく、地図のための地点のファイルが無ければ、地点は無い（admin_b1）
        self.assertEqual(check_waypoints.main(["--map", str(ROOT / "maps" / "admin_b1.yaml")]), 1)


if __name__ == "__main__":
    unittest.main()
