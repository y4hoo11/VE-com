"""地点（config/waypoints/<地図名>.yaml）と姿勢の小物（ROS に依存しない）。"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import yaml


def wrap_angle(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


@dataclass
class Pose2D:
    x: float = 0.0
    y: float = 0.0
    theta: float = 0.0  # rad, 反時計回り

    def distance_to(self, x: float, y: float) -> float:
        return math.hypot(x - self.x, y - self.y)

    def to_dict(self) -> dict:
        return {"x": round(self.x, 3), "y": round(self.y, 3), "theta": round(self.theta, 4)}


@dataclass
class Waypoint:
    name: str
    x: float
    y: float
    theta: float = 0.0
    charger: bool = False
    aliases: list[str] = field(default_factory=list)

    @property
    def pose(self) -> Pose2D:
        return Pose2D(self.x, self.y, self.theta)


class WaypointBook:
    def __init__(self, path: str | Path | None):
        self.items: list[Waypoint] = []
        if path and Path(path).exists():
            data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
            self.items = _parse_items(data)

    @classmethod
    def from_dict(cls, data: dict) -> "WaypointBook":
        """運行管理システムから届いた一覧（地点のファイルと同じ形 {"waypoints": [...]}）から作る"""
        book = cls(None)
        book.items = _parse_items(data)
        return book

    def find(self, name) -> Waypoint | None:
        if name is None:
            return None
        key = str(name).strip().lower()
        for w in self.items:
            if w.name.lower() == key or key in (a.lower() for a in w.aliases):
                return w
        return None

    def nearest(self, x: float, y: float, max_dist: float = 0.4) -> Waypoint | None:
        best, best_d = None, max_dist
        for w in self.items:
            d = math.hypot(w.x - x, w.y - y)
            if d <= best_d:
                best, best_d = w, d
        return best


def _parse_items(data: dict) -> list[Waypoint]:
    """形がおかしい（項目が辞書でない・別名が並びでない）ときは ValueError"""
    out = []
    for w in (data.get("waypoints", []) or []):
        if not isinstance(w, dict):
            raise ValueError(f"地点の形が正しくありません: {w!r}")
        aliases = w.get("aliases") or []
        if not isinstance(aliases, list):
            raise ValueError(f"地点 {w.get('name')} の別名が並びではありません: {aliases!r}")
        out.append(Waypoint(
            name=str(w["name"]), x=float(w["x"]), y=float(w["y"]),
            theta=math.radians(float(w.get("theta_deg", 0.0))),
            charger=bool(w.get("charger", False)),
            aliases=[str(a) for a in aliases],
        ))
    return out


# 届いた一覧を覚えたかどうか（receive の返り値）
NEW, SAME, BAD = "new", "same", "bad"


class MapWaypoints:
    """地図ごとの地点（MAP-053〜055）。

    運行管理システムから届いた一覧（agv/config/waypoints/<地図名>）があればそれを、無ければ地図のための地点のファイル
    （config/waypoints/<地図名>.yaml）を使う。どちらも無い地図には、地点は無い（運行管理システムの MAP-021 と同じ）。
    届いた一覧は地図ごとに覚え、使っている地図のものは「入れ替え待ち」にする。入れ替えるのは止まってから（MAP-054）か、
    地点名を使う命令が届いたとき（MAP-106。状態遷移表は spec/fleet-monitoring/states/vehicle.md）。
    """

    def __init__(self, file_for):
        self._file_for = file_for            # 地図名 → 地点のファイルのパス（無ければ None）
        self._received: dict[str, tuple[int, WaypointBook]] = {}
        self._contents: dict[str, str] = {}   # 地図名 → 届いた一覧の中身（同じ版で中身が違うものを見分ける）
        self._waiting: set[str] = set()

    def receive(self, data: dict) -> tuple[str, str]:
        """届いた一覧を覚える。(NEW・SAME・BAD, 地図の名前) を返す。
        版も中身も同じ一覧（つなぎ直したときに届き直したもの）は入れ替え直さない（SAME）。
        版が前より小さくても、同じ版で中身が違っても受け取る（運行管理システムの DB を作り直すと、版は 1 から数え直す）"""
        map_id = str(data.get("mapId") or "").strip()
        if not map_id or not isinstance(data.get("waypoints"), list):
            return BAD, map_id
        try:
            book = WaypointBook.from_dict(data)
            revision = int(data.get("revision") or 0)
        except (KeyError, TypeError, ValueError):
            return BAD, map_id
        contents = json.dumps(data["waypoints"], sort_keys=True, ensure_ascii=False)
        old = self._received.get(map_id)
        if old is not None and revision == old[0] and self._contents.get(map_id) == contents:
            return SAME, map_id
        self._received[map_id] = (revision, book)
        self._contents[map_id] = contents
        self._waiting.add(map_id)
        return NEW, map_id

    def book_for(self, map_id: str) -> tuple[WaypointBook, str]:
        """その地図の地点と、どこから取ったか（ログ用）。入れ替え待ちは消す"""
        self._waiting.discard(map_id)
        got = self._received.get(map_id)
        if got is not None:
            return got[1], f"運行管理システムから届いた一覧（版 {got[0]}）"
        path = self._file_for(map_id)
        if path:
            return WaypointBook(path), path
        return WaypointBook(None), "地点の一覧もファイルも無い"

    def waiting(self, map_id: str) -> bool:
        """使っている地図に、まだ入れ替えていない一覧が届いているか"""
        return map_id in self._waiting

    def swap_before_order(self, map_id: str) -> tuple[WaypointBook, str] | None:
        """地点名を使う命令が届いたとき、入れ替え待ちの一覧があれば、仕事の途中でも入れ替える地点を返す（MAP-106）。
        運行管理システムは新しい一覧で地点を確かめてから命令を送るので、車両も同じ一覧で地点名を引く。
        今している仕事の行き先は、もう座標に直してあるので変わらない"""
        return self.swap_if_stopped(map_id, busy=False)

    def swap_if_stopped(self, map_id: str, busy: bool) -> tuple[WaypointBook, str] | None:
        """使っている地図の一覧が届いていて、車両が止まっていれば、入れ替える地点を返す。仕事の途中なら None（MAP-053・054）"""
        if busy or not self.waiting(map_id):
            return None
        return self.book_for(map_id)


def parse_pose(value, waypoints: WaypointBook | None = None) -> Pose2D | None:
    """'Home' / [x, y, theta_deg] / {x, y, theta(rad)} / "1.0,2.0[,deg]" → Pose2D"""
    if value is None:
        return None
    if isinstance(value, Pose2D):
        return value
    if isinstance(value, (list, tuple)) and len(value) >= 2:
        th = math.radians(float(value[2])) if len(value) >= 3 else 0.0
        return Pose2D(float(value[0]), float(value[1]), th)
    if isinstance(value, dict) and "x" in value and "y" in value:
        th = value.get("theta")
        if th is None and value.get("theta_deg") is not None:
            th = math.radians(float(value["theta_deg"]))
        return Pose2D(float(value["x"]), float(value["y"]), float(th or 0.0))
    if isinstance(value, str):
        if waypoints is not None:
            wp = waypoints.find(value)
            if wp is not None:
                return wp.pose
        parts = [p for p in value.replace(" ", "").split(",") if p]
        if len(parts) in (2, 3):
            try:
                nums = [float(p) for p in parts]
            except ValueError:
                return None
            th = math.radians(nums[2]) if len(nums) == 3 else 0.0
            return Pose2D(nums[0], nums[1], th)
    return None


def has_heading(value, waypoints: WaypointBook | None = None) -> bool:
    """向きの指定があるか（地点名、[x,y,deg]、theta 付き）。無ければ「今いる方から向かう向き」にする。"""
    if isinstance(value, str):
        if waypoints is not None and waypoints.find(value) is not None:
            return True
        return len([p for p in value.split(",") if p.strip()]) == 3
    if isinstance(value, (list, tuple)):
        return len(value) >= 3
    if isinstance(value, dict):
        return value.get("theta") is not None or value.get("theta_deg") is not None
    return False
