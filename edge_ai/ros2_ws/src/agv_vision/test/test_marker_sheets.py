"""MAP-100: 番号 0〜49 のどれでも、印刷用のファイルの模様を、車両と同じ読み方で読むと、その番号として読め、
読めるマーカーは1つだけで、矢印の指す辺を上辺として読む。

ファイルは、画面の側（frontend の markerSheet.ts）が作ったもの（test/fixtures/marker-sheets-0-49.pdf。
作り方を変えたら、frontend の markerSheet.test.ts が置き直しを求めて失敗する）。
ファイルの図形（四角と矢印）を、紙の上の実際の位置のとおりに画像にし、車両の ArucoLocalizer.detect で読む。
"""
import re
from pathlib import Path

import cv2
import numpy as np
import yaml

from agv_vision.aruco_core import ArucoLocalizer

HERE = Path(__file__).resolve().parent
SHEETS = HERE / "fixtures" / "marker-sheets-0-49.pdf"
VISION = HERE.parent / "config" / "vision.yaml"
PX_PER_PT = 1.5   # 1 mm あたり約 4.3 画素（1マス 約 177 画素）


def page_drawings(pdf: bytes) -> list[str]:
    """ページの中身（図形の命令）を、ページの順に取り出す。文字の画像（/Subtype /Image）は除く"""
    pages = []
    for m in re.finditer(rb"<< ([^>]*?)/Length (\d+) >>\nstream\n", pdf):
        if b"/Subtype /Image" in m.group(1):
            continue
        start = m.end()
        pages.append(pdf[start:start + int(m.group(2))].decode("ascii"))
    return pages


def media_box(pdf: bytes) -> tuple[float, float]:
    w, h = re.search(rb"/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]", pdf).groups()
    return float(w), float(h)


def rasterize(drawing: str, w_pt: float, h_pt: float):
    """四角（re f）と矢印（m l … h f）を塗る。gray の 0 が黒・1 が白。矢印の点（画像の座標）も返す"""
    W, H = int(w_pt * PX_PER_PT), int(h_pt * PX_PER_PT)
    img = np.full((H, W), 255, np.uint8)
    to_px = lambda x, y: (float(x) * PX_PER_PT, (h_pt - float(y)) * PX_PER_PT)
    arrow = None
    for line in drawing.splitlines():
        t = line.split()
        if not t or t[0] == "q":
            continue   # 文字の画像を置く命令
        gray = int(round(float(t[0]) * 255))
        if t[-2:] == ["re", "f"]:
            x, y, w, h = map(float, t[2:6])
            x0, y1 = to_px(x, y)
            x1, y0 = to_px(x + w, y + h)
            cv2.rectangle(img, (round(x0), round(y0)), (round(x1) - 1, round(y1) - 1), gray, -1)
        elif t[-2:] == ["h", "f"]:
            nums = [v for v in t[2:-2] if v not in ("m", "l")]
            pts = np.array([to_px(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)])
            cv2.fillPoly(img, [np.round(pts).astype(np.int32)], gray)
            arrow = pts
    return img, arrow


def vehicle_reader() -> ArucoLocalizer:
    params = yaml.safe_load(VISION.read_text(encoding="utf-8"))["/**"]["ros__parameters"]
    cam = {"x": 0.0, "y": 0.0, "z": 0.15, "pitch_deg": 0.0, "yaw_deg": 0.0}
    return ArucoLocalizer(params, cam, None, {})   # 車両の設定の辞書・読み方。貼った位置は使わない


def test_each_sheet_reads_as_its_number_with_the_arrow_on_the_top_edge():
    pdf = SHEETS.read_bytes()
    w_pt, h_pt = media_box(pdf)
    pages = page_drawings(pdf)
    assert len(pages) == 50
    reader = vehicle_reader()
    for marker_id, drawing in enumerate(pages):
        img, arrow = rasterize(drawing, w_pt, h_pt)
        found = reader.detect(img)
        assert [o.id for o in found] == [marker_id], f"{marker_id} 枚目から読めたマーカー: {[o.id for o in found]}"
        # OpenCV の角の順番は、マーカーの左上・右上・右下・左下。上辺は 0→1 の辺
        c = found[0].corners
        top_y = (c[0][1] + c[1][1]) / 2
        bottom_y = (c[2][1] + c[3][1]) / 2
        assert top_y < bottom_y, f"{marker_id}: 上辺が紙の上にない"
        assert c[0][0] < c[1][0], f"{marker_id}: 左右が入れ替わっている"
        tip = arrow[np.argmin(arrow[:, 1])]
        assert tip[1] < min(c[:, 1]), f"{marker_id}: 矢印が模様より上にない"
        assert c[0][0] < tip[0] < c[1][0], f"{marker_id}: 矢印が上辺を指していない"
