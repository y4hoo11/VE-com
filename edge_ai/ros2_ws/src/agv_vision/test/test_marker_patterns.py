"""MAP-092: 画面が出す模様（packages/domain/src/map/markerPatterns.ts の表）は、番号 0〜49 のどれでも、
車両がその番号として読む模様（OpenCV の ArUco DICT_4X4_50）と同じである。"""
import re
from pathlib import Path

import yaml

from agv_vision.aruco_core import _get_dictionary, marker_image

REPO = Path(__file__).resolve().parents[5]
TABLE = REPO / "packages" / "domain" / "src" / "map" / "markerPatterns.ts"
VISION = Path(__file__).resolve().parents[1] / "config" / "vision.yaml"


def screen_patterns() -> list[str]:
    src = TABLE.read_text(encoding="utf-8")
    body = src[src.index("MARKER_PATTERNS"):src.index("];")]
    return re.findall(r"'([01]{16})'", body)


def test_screen_patterns_match_what_the_vehicle_reads():
    params = yaml.safe_load(VISION.read_text(encoding="utf-8"))["/**"]["ros__parameters"]
    vehicle = _get_dictionary(params["aruco_dict"])   # 車両が読む辞書（config/vision.yaml）
    patterns = screen_patterns()
    assert len(patterns) == 50
    for marker_id, pattern in enumerate(patterns):
        img = marker_image(vehicle, marker_id, 6)   # 1マス 1 画素（外側の黒い1周を含む 6 × 6）
        inner = "".join("1" if v > 127 else "0" for v in img[1:5, 1:5].flatten())
        assert inner == pattern, f"番号 {marker_id} の模様が、車両が読む模様と違う"
