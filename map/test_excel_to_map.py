"""map/excel_to_map.py のテスト（CI の「車両側のテスト」で回す）"""
from __future__ import annotations

import sys
from pathlib import Path

import openpyxl
import pytest
from openpyxl.styles import Border, PatternFill, Side

sys.path.insert(0, str(Path(__file__).resolve().parent))
import excel_to_map as em  # noqa: E402

HERE = Path(__file__).resolve().parent
GRAY, BLACK, RED = "A6A6A6", "000000", "FF0000"


def paint(ws, cells: str, rgb: str) -> None:
    for row in ws[cells if ":" in cells else f"{cells}:{cells}"]:
        for c in row:
            c.fill = PatternFill("solid", fgColor=rgb)


def room(path: Path, title: str = "room", draw=None) -> Path:
    """B2:E5 を黒で囲み、中の C3:D4 を灰色にした部屋（4x4 マス = 2 m 四方）。draw で描き足す"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = title
    paint(ws, "B2:E5", BLACK)
    paint(ws, "C3:D4", GRAY)
    if draw:
        draw(ws)
    wb.save(path)
    return path


def pixels(src: Path, sheet: str | None = None):
    maps, errors = em.build(src)
    assert errors == []
    pgm = maps[sheet or next(iter(maps))][f"{sheet or next(iter(maps))}.pgm"]
    w, h = map(int, pgm.split(b"\n")[2].split())
    img = pgm[-w * h:]
    return (lambda x, y: img[y * w + x]), w, h  # y は上から


@pytest.mark.parametrize("xlsx", sorted(HERE.glob("*.xlsx")), ids=lambda p: p.name)
def test_コミットした地図は_Excelから作り直したものと同じ(xlsx):
    maps, errors = em.build(xlsx)
    assert errors == []
    for map_id, files in maps.items():
        for name, data in files.items():
            assert (em.DEFAULT_OUT / name).read_bytes() == data, f"{name} を作り直してください（python map/excel_to_map.py {xlsx.name}）"


def test_灰色は走れる所_黒は壁_範囲の左下の角が原点(tmp_path):
    px, w, h = pixels(room(tmp_path / "a.xlsx"))
    assert (w, h) == (40, 40)                      # 4 マス x 10 ピクセル
    assert px(0, h - 1) == em.OCC                  # 左下の角は壁
    assert px(15, 15) == em.FREE                   # 中は走れる所
    maps, _ = em.build(tmp_path / "a.xlsx")
    assert b"origin: [0.0, 0.0, 0.0]" in maps["room"]["room.yaml"]


def test_塗らないマスは測れない所(tmp_path):
    px, _, _ = pixels(room(tmp_path / "a.xlsx", draw=lambda ws: setattr(ws["C3"], "fill", PatternFill(fill_type=None))))
    assert px(15, 15) == em.UNKNOWN


def test_太線の罫線は薄い壁になる(tmp_path):
    thick = Side(style="thick")
    px, _, _ = pixels(room(tmp_path / "a.xlsx", draw=lambda ws: setattr(ws["C3"], "border", Border(right=thick))))
    assert px(20, 15) == em.OCC                    # C と D の境目（x 1.0 m）
    assert px(25, 15) == em.FREE


def test_細い罫線は無視する(tmp_path):
    thin = Side(style="thin")
    px, _, _ = pixels(room(tmp_path / "a.xlsx", draw=lambda ws: setattr(ws["C3"], "border", Border(right=thin))))
    assert px(20, 15) == em.FREE


def test_外周の外に塗った灰色は測れない所(tmp_path):
    def draw(ws):
        paint(ws, "G7", BLACK)       # 範囲を右下へ広げる柱
        paint(ws, "B7:F7", GRAY)     # 外周の外の灰色
    px, w, h = pixels(room(tmp_path / "a.xlsx", draw=draw))
    assert (w, h) == (60, 60)
    assert px(15, 55) == em.UNKNOWN
    assert px(15, 15) == em.FREE                   # 外周の中はそのまま


def test_色の付いたマスは_場所を示して断る(tmp_path):
    maps, errors = em.build(room(tmp_path / "a.xlsx", draw=lambda ws: paint(ws, "C3", RED)))
    assert maps == {}
    assert errors == ["room!C3: 使えない色です（#FF0000）。白・黒・灰色だけを使ってください"]


def test_シート名が地図名の形でなければ断る(tmp_path):
    maps, errors = em.build(room(tmp_path / "a.xlsx", title="部屋"))
    assert maps == {}
    assert "シート名を地図名" in errors[0]


def test_書いた地図は_checkで同じと分かり_yamlの改行はLF(tmp_path):
    src = room(tmp_path / "a.xlsx")
    assert em.main([str(src), "--out", str(tmp_path)]) == 0
    assert b"\r\n" not in (tmp_path / "room.yaml").read_bytes()
    assert em.main([str(src), "--out", str(tmp_path), "--check"]) == 0


def test_Excelを直して作り直さなければ_checkで知らせる(tmp_path):
    src = room(tmp_path / "a.xlsx")
    em.main([str(src), "--out", str(tmp_path)])
    room(src, draw=lambda ws: paint(ws, "C3", BLACK))
    assert em.main([str(src), "--out", str(tmp_path), "--check"]) == 1


def test_無いシートを選ぶと断る(tmp_path):
    maps, errors = em.build(room(tmp_path / "a.xlsx"), ["nai"])
    assert maps == {}
    assert "シート nai がありません" in errors[0]
