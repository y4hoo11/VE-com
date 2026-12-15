"""マーカーで自己位置を補正する（spec/vehicle-control/marker-localization.feature）のテスト。

ROS もカメラもいらない。VCTRL-100 は合成した画像をマーカーの検出に通し、
それ以外は補正の判断（marker_correction.py）を直接呼ぶ。

    cd edge_ai/ros2_ws/src/agv_vision
    python3 -m pytest test -q
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agv_vision.aruco_core import ArucoLocalizer, MapMarkers, Pose2D, load_markers, marker_image  # noqa: E402
from agv_vision.marker_correction import (CorrectionSettings, MarkerCorrector, correction_covariance,  # noqa: E402
                                          localization_quality)

MARKERS = ROOT / "config" / "markers" / "demo_map.yaml"
VISION = {"aruco_dict": "DICT_4X4_50", "marker_size": 0.25, "max_marker_distance": 2.5, "min_size_px": 60.0}
# 下を向けずに取り付けたカメラ（マーカーが画像の真ん中に映るように）
LEVEL_MOUNT = {"x": 0.18, "y": 0.0, "z": 0.15, "pitch_deg": 0.0, "yaw_deg": 0.0}
W, H = 640, 480

# マーカー 0 は (-2.25, 1.0) の壁に、-y の向きに貼ってある（Background）
MARKER0 = (-2.25, 1.0)


def facing_marker0(camera_distance: float) -> Pose2D:
    """マーカー 0 の正面で、カメラからマーカーまでが camera_distance になる車体の位置"""
    return Pose2D(MARKER0[0], MARKER0[1] - camera_distance - LEVEL_MOUNT["x"], math.pi / 2)


def camera_for(size_px: float, distance: float) -> ArucoLocalizer:
    """camera_distance 先の一辺 0.25 m のマーカーが、一辺 size_px 画素に映るカメラ"""
    loc = ArucoLocalizer(VISION, LEVEL_MOUNT, None, load_markers(MARKERS))
    f = size_px * distance / VISION["marker_size"]
    loc.set_intrinsics([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]], [0, 0, 0, 0, 0], W, H)
    return loc


def render(loc: ArucoLocalizer, place_of: int, draw_id: int, robot: Pose2D) -> np.ndarray:
    """マーカー place_of を貼った所に、番号 draw_id のマーカーを描いた画像"""
    pts = loc.project_marker(place_of, robot, W, H)
    img = np.full((H, W, 3), 200, np.uint8)
    mk = cv2.copyMakeBorder(marker_image(loc.dictionary, draw_id, 200), 40, 40, 40, 40, cv2.BORDER_CONSTANT, value=255)
    src = np.float32([[40, 40], [240, 40], [240, 240], [40, 240]])
    Hm = cv2.getPerspectiveTransform(src, np.float32(pts))
    warp = cv2.warpPerspective(cv2.cvtColor(mk, cv2.COLOR_GRAY2BGR), Hm, (W, H))
    mask = cv2.warpPerspective(np.full(mk.shape, 255, np.uint8), Hm, (W, H))
    img[mask > 0] = warp[mask > 0]
    return img


def seen(loc: ArucoLocalizer, draw_id: int, distance: float):
    obs = [o for o in loc.detect(render(loc, 0, draw_id, facing_marker0(distance))) if o.id == draw_id]
    assert len(obs) == 1
    return obs[0]


# ----------------------------------------------------------------------
#  補正に使えるマーカー
# ----------------------------------------------------------------------
# Background: マーカーは一辺 250 mm（自律走行PC の設定と、テストの値がそろっていること）
def test_マーカーの大きさは250mm():
    import yaml
    cfg = yaml.safe_load((ROOT / "config" / "vision.yaml").read_text(encoding="utf-8"))
    assert cfg["/**"]["ros__parameters"]["marker_size"] == 0.25 == VISION["marker_size"]


# VCTRL-100
@pytest.mark.parametrize("draw_id, distance, size_px", [
    (0, 3.0, 80),    # カメラから 3.0 m 先のマーカー 0（一辺 80 画素）
    (0, 2.0, 50),    # カメラから 2.0 m 先のマーカー 0（一辺 50 画素）
    (7, 1.0, 100),   # カメラから 1.0 m 先の、貼った位置を知らないマーカー 7（一辺 100 画素）
])
def test_VCTRL_100_遠い_小さい_知らないマーカーは補正に使わない(draw_id, distance, size_px):
    o = seen(camera_for(size_px, distance), draw_id, distance)
    assert o.distance == pytest.approx(distance, abs=0.05)
    assert o.size_px == pytest.approx(size_px, abs=3)
    assert not o.pose_reliable


# VCTRL-100（比べるため: 2.5 m 以内・一辺 60 画素以上の、知っているマーカーは使う）
def test_VCTRL_100_近くに大きく映った知っているマーカーは補正に使う():
    o = seen(camera_for(80, 1.5), 0, 1.5)
    assert o.pose_reliable
    truth = facing_marker0(1.5)
    assert math.hypot(o.robot_pose.x - truth.x, o.robot_pose.y - truth.y) < 0.05


# ----------------------------------------------------------------------
#  補正の判断
# ----------------------------------------------------------------------
NOW = 1000.0
HERE = facing_marker0(1.5)   # 今の推定


def shifted(dist: float = 0.0, deg: float = 0.0, base: Pose2D = HERE) -> Pose2D:
    """今の推定から、前（+y）へ dist m、向きを deg 度ずらした位置"""
    return Pose2D(base.x, base.y + dist, base.theta + math.radians(deg))


def decide(c: MarkerCorrector, poses, *, quality: float, speed: float = 0.0, yaw_rate: float = 0.0,
           now: float = NOW, estimate: Pose2D | None = HERE, started: bool = True):
    return c.decide(poses, pose_then=estimate, pose_now=estimate, estimation_started=started, quality=quality,
                    speed=speed, yaw_rate=yaw_rate, now=now)


def corrector(last_correction_ago: float = 10.0) -> MarkerCorrector:
    return MarkerCorrector(CorrectionSettings(), last_correction_at=NOW - last_correction_ago)


def assert_pose(p: Pose2D, want: Pose2D):
    assert p.x == pytest.approx(want.x, abs=1e-9)
    assert p.y == pytest.approx(want.y, abs=1e-9)
    assert p.theta == pytest.approx(want.theta, abs=1e-9)


# VCTRL-101
def test_VCTRL_101_2つのマーカーが映ったら2つから求めた位置の平均で補正する():
    from_0 = Pose2D(HERE.x + 0.10, HERE.y, HERE.theta + math.radians(4))
    from_1 = Pose2D(HERE.x - 0.30, HERE.y + 0.20, HERE.theta - math.radians(2))
    r = decide(corrector(), [from_0, from_1], quality=0.3)
    assert r is not None
    assert_pose(r.pose, Pose2D(HERE.x - 0.10, HERE.y + 0.10, HERE.theta + math.radians(1)))


# VCTRL-102
@pytest.mark.parametrize("quality, dist, deg, corrects", [
    (0.5, 0.20, 5, True),
    (0.8, 0.40, 5, True),
    (0.8, 0.20, 20, True),
    (0.8, 0.20, 5, False),
])
def test_VCTRL_102_確からしさが低いか_ずれが大きいときだけ補正する(quality, dist, deg, corrects):
    target = shifted(dist, deg)
    r = decide(corrector(), [target], quality=quality)
    if corrects:
        assert r is not None
        assert_pose(r.pose, target)
    else:
        assert r is None


# VCTRL-102（横へのずれも、位置のずれに数える）
def test_VCTRL_102_横へのずれも位置のずれに数える():
    side = Pose2D(HERE.x + 0.40, HERE.y, HERE.theta)
    r = decide(corrector(), [side], quality=0.8)
    assert r is not None and r.error == pytest.approx(0.40)
    assert decide(corrector(), [Pose2D(HERE.x + 0.30, HERE.y + 0.30, HERE.theta)], quality=0.8) is not None


# VCTRL-102（境目: 確からしさ 0.6 ちょうど・ずれ 0.35 m ちょうど・15 度ちょうどは補正しない）
def test_VCTRL_102_境目ちょうどなら補正しない():
    assert decide(corrector(), [shifted(0.20, 5)], quality=0.6) is None
    assert decide(corrector(), [shifted(0.35, 5)], quality=0.8) is None
    assert decide(corrector(), [shifted(0.20, 15)], quality=0.8) is None


# VCTRL-103
@pytest.mark.parametrize("speed, yaw_rate_deg, ago", [
    (0.40, 0, 10),   # 前へ 0.40 m/秒で走っていて、直前の補正から 10 秒
    (0.0, 40, 10),   # 1 秒に 40 度で向きを変えていて、直前の補正から 10 秒
    (0.0, 0, 2),     # 止まっていて、直前の補正から 2 秒
])
def test_VCTRL_103_速く動いているときと補正した直後は補正しない(speed, yaw_rate_deg, ago):
    r = decide(corrector(ago), [shifted(0.20)], quality=0.3, speed=speed, yaw_rate=math.radians(yaw_rate_deg))
    assert r is None


# VCTRL-103（補正すると、そこから 3 秒は補正しない）
def test_VCTRL_103_補正してから3秒たつまでは補正しない():
    c = corrector()
    assert decide(c, [shifted(0.20)], quality=0.3) is not None
    assert decide(c, [shifted(0.20)], quality=0.3, now=NOW + 2.0) is None
    assert decide(c, [shifted(0.20)], quality=0.3, now=NOW + 3.0) is not None
    # 推定を始めたときも同じ
    c = corrector()
    assert decide(c, [HERE], quality=0.0, estimate=None, started=False) is not None
    assert decide(c, [shifted(0.20)], quality=0.3, now=NOW + 2.0) is None


# VCTRL-103（比べるため: 後ろへ走っていても、速さの大きさで見る。境目ちょうどの速さなら補正する）
def test_VCTRL_103_速さの境目():
    assert decide(corrector(), [shifted(0.20)], quality=0.3, speed=-0.40) is None
    assert decide(corrector(), [shifted(0.20)], quality=0.3, yaw_rate=-math.radians(40)) is None
    assert decide(corrector(), [shifted(0.20)], quality=0.3, speed=0.35, yaw_rate=0.5) is not None
    assert decide(corrector(3.0), [shifted(0.20)], quality=0.3) is not None


# VCTRL-104
@pytest.mark.parametrize("apart, corrects", [(0.1, True), (0.5, False)])
def test_VCTRL_104_大きくずれるときは同じ位置が3回求まってから補正する(apart, corrects):
    c = corrector()
    first, second, third = shifted(1.5), shifted(1.5 + apart / 2), shifted(1.5 + apart)
    assert decide(c, [first], quality=0.5) is None
    assert decide(c, [second], quality=0.5) is None
    r = decide(c, [third], quality=0.5)
    if corrects:
        assert r is not None
        assert_pose(r.pose, third)
    else:
        assert r is None
    assert c.jump_poses == []   # 数えた回数を 0 に戻す


# VCTRL-104（横に離れていても、1回目と3回目の離れ方に数える）
def test_VCTRL_104_横に0_5m離れていれば補正しない():
    c = corrector()
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [Pose2D(HERE.x + 0.5, HERE.y + 1.5, HERE.theta)], quality=0.5) is None


# VCTRL-104（間にマーカーが映らない時があっても数え続ける）
def test_VCTRL_104_間にマーカーが映らなくても数え続ける():
    c = corrector()
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [], quality=0.5) is None
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [], quality=0.5) is None
    assert decide(c, [shifted(1.5)], quality=0.5) is not None


# VCTRL-104（1 m 以内のずれで補正の条件を満たす映り方があると、数え直す）
def test_VCTRL_104_1m以内のずれで補正すると数え直す():
    c = corrector()
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [shifted(1.5)], quality=0.5) is None
    assert decide(c, [shifted(0.5)], quality=0.5) is not None   # 1 m 以内のずれ → 補正して、数え直す
    c.last_correction_at = NOW - 10
    assert decide(c, [shifted(1.5)], quality=0.5) is None       # 1回目に戻る


# VCTRL-105
def test_VCTRL_105_確からしさが0_4以下なら大きくずれていても1回で補正する():
    target = shifted(1.5)
    r = decide(corrector(), [target], quality=0.3)
    assert r is not None
    assert_pose(r.pose, target)
    assert decide(corrector(), [target], quality=0.4) is not None   # 0.4 ちょうども1回で補正する


# VCTRL-106
def test_VCTRL_106_推定がまだ始まっていなければ_マーカーから求めた位置から推定を始める():
    marker_pose = Pose2D(-2.25, -0.68, math.pi / 2)
    # 速く動いていても、直前に補正していても、教える
    c = corrector(last_correction_ago=0.5)
    r = decide(c, [marker_pose], quality=0.0, speed=1.0, yaw_rate=2.0, estimate=None, started=False)
    assert r is not None and r.initial
    assert_pose(r.pose, marker_pose)
    # 推定が始まるまで、映るたびに教え直す
    r2 = decide(c, [marker_pose], quality=0.0, estimate=None, started=False, now=NOW + 0.2)
    assert r2 is not None and r2.initial


# VCTRL-106（推定の結果を受け取ったことがあれば、推定の位置が分からなくても教えない）
def test_VCTRL_106_推定が一度始まっていれば初めの位置として教えない():
    assert decide(corrector(), [shifted(0.2)], quality=0.3, estimate=None, started=True) is None


# VCTRL-107（補正した直後の確からしさの計算。見失ったことを解くのは実機で確かめる）
def test_VCTRL_107_補正した位置の不確かさから計算した確からしさは0_45以上():
    cov = correction_covariance(0.08, 6.0)
    assert len(cov) == 36
    assert [i for i, v in enumerate(cov) if v != 0.0] == [0, 7, 35]
    q = localization_quality(cov)
    assert q >= 0.45
    assert q == pytest.approx(0.709, abs=0.005)


# VCTRL-107（見失って止まっている＝確からしさ 0.2 でも補正する）
def test_VCTRL_107_見失って止まっていてもマーカーで補正する():
    assert decide(corrector(), [shifted(0.2)], quality=0.2) is not None


# 設定の読み込み（vision.yaml の correction に無い項目は既定の値）
def test_設定は_vision_yaml_の値で上書きできる():
    s = CorrectionSettings.from_cfg({"enabled": True, "cooldown_s": 5, "big_jump_frames": 4.0})
    assert s.cooldown_s == 5.0 and isinstance(s.cooldown_s, float)
    assert s.big_jump_frames == 4 and isinstance(s.big_jump_frames, int)
    assert s.when_quality_below == 0.6


# ----------------------------------------------------------------------
#  運行管理システムから届いたマーカーの位置（spec/map/marker-editing.feature）
# ----------------------------------------------------------------------
# 運行管理システムが送る一覧（mqttMarkerPublisher の形。z はマーカーの中心の高さ）
WAREHOUSE_A = {"mapId": "warehouse_a", "revision": 2, "markers": [
    {"id": 0, "mount": "wall", "x": 0.0, "y": 0.0, "z": 0.175, "facing_deg": 0},
    {"id": 1, "mount": "wall", "x": -13.5, "y": 13.5, "z": 0.175, "facing_deg": 180},
]}


def files(map_id: str) -> str:
    """車両と同じく、地図ごとのマーカーの位置のファイル（config/markers/<地図名>.yaml）"""
    return str(ROOT / "config" / "markers" / f"{map_id}.yaml")


def test_届いていない地図は_その地図のファイルのマーカーを使い_ファイルが無ければ無し():
    mm = MapMarkers(files)
    assert sorted(mm.for_map("demo_map")) == [0, 1, 2, 3]
    assert mm.for_map("warehouse_a") == {}          # config/markers/warehouse_a.yaml は無い
    assert mm.for_map(None) == {}


def test_届いた一覧はファイルより優先し_形のおかしい一覧は使わない():
    mm = MapMarkers(files)
    assert mm.receive({**WAREHOUSE_A, "mapId": "demo_map"}) == ("new", "demo_map")
    assert mm.for_map("demo_map")[1].x == -13.5
    assert mm.receive({**WAREHOUSE_A, "mapId": "demo_map"}) == ("same", "demo_map")   # つなぎ直して届き直した同じ版
    for bad in ([{"id": 5}], [None], ["0"]):
        assert mm.receive({"mapId": "demo_map", "revision": 9, "markers": bad})[0] == "bad"
    assert sorted(mm.for_map("demo_map")) == [0, 1]
    # 版が小さくても受け取る（DB を作り直すと 1 から数え直す）
    assert mm.receive({"mapId": "demo_map", "revision": 1, "markers": []}) == ("new", "demo_map")
    assert mm.for_map("demo_map") == {}
    # 同じ版でも、中身が違えば受け取る（DB を作り直したあと、前と同じ版になったとき）
    assert mm.receive({**WAREHOUSE_A, "mapId": "demo_map", "revision": 1}) == ("new", "demo_map")
    assert sorted(mm.for_map("demo_map")) == [0, 1]


def test_地図のファイルの形が正しくなければ_ValueError_で知らせる(tmp_path):
    bad = tmp_path / "warehouse_b.yaml"
    bad.write_text("markers:\n  - id: 0\n    mount: wall\n", encoding="utf-8")   # x・y が無い
    mm = MapMarkers(lambda m: str(bad))
    with pytest.raises(ValueError):
        mm.for_map("warehouse_b")


# MAP-075（走っている途中でもすぐ入れ替え、次に見つけたときから使う）
def test_MAP_075_届いた一覧のマーカー1の位置で自分の位置を補正する():
    mm = MapMarkers(files)
    mm.receive(WAREHOUSE_A)
    loc = camera_for(100, 1.0)
    loc.set_markers(mm.for_map("warehouse_a"))
    # マーカー 1 は -x を向いて貼ってあるので、その 1.0 m 手前で +x を向いている
    robot = Pose2D(-13.5 - 1.0 - LEVEL_MOUNT["x"], 13.5, 0.0)
    obs = [o for o in loc.detect(render(loc, 1, 1, robot)) if o.id == 1]
    assert len(obs) == 1 and obs[0].pose_reliable
    assert obs[0].robot_pose.x == pytest.approx(robot.x, abs=0.05)
    assert obs[0].robot_pose.y == pytest.approx(robot.y, abs=0.05)


# MAP-076
def test_MAP_076_一覧から消えたマーカーは見つけても補正に使わない():
    mm = MapMarkers(files)
    loc = camera_for(100, 1.0)
    img = render(loc, 0, 0, facing_marker0(1.0))     # 消える前の位置に貼ってあるマーカー 0 が映る
    assert seen(loc, 0, 1.0).pose_reliable
    mm.receive({"mapId": "demo_map", "revision": 3, "markers": []})
    loc.set_markers(mm.for_map("demo_map"))
    obs = [o for o in loc.detect(img) if o.id == 0]
    assert len(obs) == 1 and not obs[0].pose_reliable and obs[0].robot_pose is None
