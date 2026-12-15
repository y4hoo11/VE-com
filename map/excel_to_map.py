"""
Excel で描いた部屋から、地図（<地図名>.pgm と <地図名>.yaml）を作る。描き方と、作ったあとにすることは map/README.md

使い方:
  python map/excel_to_map.py map/admin_b1.xlsx                  # すべてのシートを地図にする
  python map/excel_to_map.py map/admin_b1.xlsx --sheet admin_b1 # 選んだシートだけ（何度でも付けられる）
  python map/excel_to_map.py map/admin_b1.xlsx --check          # 書かずに、今ある地図が Excel と同じかを確かめる
  python map/excel_to_map.py map/admin_b1.xlsx --out <フォルダ>
  出力フォルダの既定は edge_ai/ros2_ws/src/agv_navigation/maps（車両・運行管理システム・画面が読む所）
"""
from __future__ import annotations

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from collections import deque
from pathlib import Path

import openpyxl
from openpyxl.styles.colors import COLOR_INDEX

CELL_M = 0.5           # 1マスの大きさ [m]
RES = 0.05             # 1ピクセルの大きさ [m]
PX = round(CELL_M / RES)  # 1マスのピクセル数
FREE, OCC, UNKNOWN = 254, 0, 205
WALL_BORDERS = {"medium", "thick"}  # 太線とみなす罫線
MAP_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")  # 運行管理システムの地図名の決まり（packages/domain の isMapId）と同じ
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "edge_ai/ros2_ws/src/agv_navigation/maps"

# Office の既定のテーマ（白、黒、灰色、紺、…）。ブックにテーマがあれば、そちらを使う
DEFAULT_THEME = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"]


def theme_colors(wb) -> list[str]:
    """テーマの色（Excel の色の番号の順: 背景1, テキスト1, 背景2, テキスト2, アクセント1〜6）"""
    if not getattr(wb, "loaded_theme", None):
        return DEFAULT_THEME
    ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
    scheme = ET.fromstring(wb.loaded_theme).find(".//a:clrScheme", ns)
    if scheme is None:
        return DEFAULT_THEME
    def val(name):
        el = scheme.find(f"a:{name}", ns)
        c = el[0] if el is not None and len(el) else None
        return (c.get("lastClr") or c.get("val")) if c is not None else None
    names = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"]
    got = [val(n) for n in names]
    return [g or d for g, d in zip(got, DEFAULT_THEME)]


def fill_rgb(cell, theme: list[str]) -> tuple[int, int, int] | None:
    """マスの塗りつぶしの色。塗っていなければ None"""
    f = cell.fill
    if not f or not f.fill_type or f.fill_type == "none":
        return None
    if f.fill_type != "solid":
        raise ValueError("模様の塗りつぶしは使えません")
    c = f.fgColor
    if c.type == "rgb":
        hexs = c.rgb[-6:]
    elif c.type == "theme" and c.theme < len(theme):
        hexs = theme[c.theme]
    elif c.type == "indexed" and c.indexed < len(COLOR_INDEX):
        hexs = COLOR_INDEX[c.indexed][-6:]
    else:
        raise ValueError("色を読めません")
    rgb = [int(hexs[i:i + 2], 16) for i in (0, 2, 4)]
    t = c.tint or 0.0  # 明るさの調整（-1〜1）。色の名前の「黒 + 25%」など
    rgb = [round(v * (1 + t)) if t < 0 else round(v + (255 - v) * t) for v in rgb]
    return tuple(rgb)


def classify(rgb) -> int:
    """色 → 走れる所（灰色）・壁（黒）・測れない所（塗らない）。色の付いた色は使えない"""
    if rgb is None:
        return UNKNOWN
    if max(rgb) - min(rgb) > 40:
        raise ValueError(f"使えない色です（#{''.join(f'{v:02X}' for v in rgb)}）。白・黒・灰色だけを使ってください")
    lum = sum(rgb) / 3
    return OCC if lum <= 64 else UNKNOWN if lum >= 250 else FREE


def convert_sheet(ws, theme) -> tuple[bytearray, int, int, list[str]]:
    """シート → 地図の画素（上の行から。値は FREE・OCC・UNKNOWN）、横と縦のピクセル数、誤りの一覧"""
    errors: list[str] = []
    cells: dict[tuple[int, int], int] = {}  # (行, 列) → 走れる所・壁（塗ったマスだけ）
    h_edges: set[tuple[int, int]] = set()   # (k, 列): 行 k の上の辺が太線
    v_edges: set[tuple[int, int]] = set()   # (行, k): 列 k の左の辺が太線
    for row in ws.iter_rows():
        for c in row:
            try:
                kind = classify(fill_rgb(c, theme))
                if kind != UNKNOWN:
                    cells[(c.row, c.column)] = kind
            except ValueError as e:
                errors.append(f"{ws.title}!{c.coordinate}: {e}")
            b = c.border  # 罫線の無い辺は None のこともある
            if getattr(b.top, "style", None) in WALL_BORDERS: h_edges.add((c.row, c.column))
            if getattr(b.bottom, "style", None) in WALL_BORDERS: h_edges.add((c.row + 1, c.column))
            if getattr(b.left, "style", None) in WALL_BORDERS: v_edges.add((c.row, c.column))
            if getattr(b.right, "style", None) in WALL_BORDERS: v_edges.add((c.row, c.column + 1))
    if errors:
        return bytearray(), 0, 0, errors
    if FREE not in cells.values():
        return bytearray(), 0, 0, [f"{ws.title}: 走れる所（灰色のマス）がありません"]

    # 範囲（行 r0〜r1-1、列 c0〜c1-1）= 壁（太線と黒のマス）を囲む範囲。壁が無ければ、灰色のマスを囲む範囲。
    # 範囲の外に塗った灰色は使わない（外まで塗っても、(0, 0) が動かないように）
    walls = [rc for rc, kind in cells.items() if kind == OCC]
    boxed = walls if (walls or h_edges or v_edges) else list(cells)
    r0 = min([r for r, _ in boxed] + [k for k, _ in h_edges] + [r for r, _ in v_edges])
    r1 = max([r + 1 for r, _ in boxed] + [k for k, _ in h_edges] + [r + 1 for r, _ in v_edges])
    c0 = min([c for _, c in boxed] + [c for _, c in h_edges] + [k for _, k in v_edges])
    c1 = max([c + 1 for _, c in boxed] + [c + 1 for _, c in h_edges] + [k for _, k in v_edges])
    cells = {(r, c): kind for (r, c), kind in cells.items() if r0 <= r < r1 and c0 <= c < c1}
    w, h = (c1 - c0) * PX, (r1 - r0) * PX
    img = bytearray([UNKNOWN]) * (w * h)

    for (r, c), kind in cells.items():
        for y in range((r - r0) * PX, (r - r0 + 1) * PX):
            img[y * w + (c - c0) * PX:y * w + (c - c0 + 1) * PX] = bytes([kind]) * PX
    for k, c in h_edges:  # 横の壁: 辺の下のマスの、いちばん上のピクセルの行（範囲の下の端は、その内側）。
        if c0 <= c < c1:    # 右へ 1 ピクセル延ばし、縦の壁との角を閉じる
            y = min((k - r0) * PX, h - 1)
            x0, x1 = (c - c0) * PX, min((c - c0 + 1) * PX + 1, w)
            img[y * w + x0:y * w + x1] = bytes([OCC]) * (x1 - x0)
    for r, k in v_edges:  # 縦の壁: 辺の右のマスの、いちばん左のピクセルの列（範囲の右の端は、その内側）
        if r0 <= r < r1:
            x = min((k - c0) * PX, w - 1)
            for y in range((r - r0) * PX, (r - r0 + 1) * PX):
                img[y * w + x] = OCC

    # 外周の外（画像の端から、壁を越えずに行ける走れる所）を、測れない所にする
    q = deque(i for i in range(w * h) if (i % w in (0, w - 1) or i // w in (0, h - 1)) and img[i] == FREE)
    for i in q:
        img[i] = UNKNOWN
    while q:
        i = q.popleft()
        x, y = i % w, i // w
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            j = ny * w + nx
            if 0 <= nx < w and 0 <= ny < h and img[j] == FREE:
                img[j] = UNKNOWN
                q.append(j)
    return img, w, h, []


def map_files(src_name: str, map_id: str, img: bytearray, w: int, h: int) -> dict[str, bytes]:
    """地図のファイルの名前 → 中身。yaml の改行は LF（.gitattributes と同じ。Windows で作っても差分が出ない）"""
    note = f"# {map_id}: {src_name} から map/excel_to_map.py で作った（1マス {CELL_M} m）\n"
    yaml = (
        f"image: {map_id}.pgm\n"
        "mode: trinary\n"
        f"resolution: {RES}       # 1ピクセルあたり {RES} m\n"
        "origin: [0.0, 0.0, 0.0] # Excel の範囲の左下の角が (0, 0)。x = 右、y = 上\n"
        f"# {src_name} のシート {map_id} から map/excel_to_map.py で作った。直すときは Excel を直して作り直す\n"
        "negate: 0\n"
        "occupied_thresh: 0.65\n"
        "free_thresh: 0.25\n"
    )
    return {
        f"{map_id}.pgm": f"P5\n{note}{w} {h}\n255\n".encode() + bytes(img),
        f"{map_id}.yaml": yaml.encode("utf-8"),
    }


def build(src: Path, sheets: list[str] | None = None) -> tuple[dict[str, dict[str, bytes]], list[str]]:
    """Excel → {地図名: {ファイル名: 中身}} と誤りの一覧。sheets を渡せば、そのシートだけ"""
    wb = openpyxl.load_workbook(src)
    theme = theme_colors(wb)
    errors: list[str] = []
    missing = [s for s in sheets or [] if s not in wb.sheetnames]
    if missing:
        errors.append(f"{src.name} にシート {', '.join(missing)} がありません（あるのは {', '.join(wb.sheetnames)}）")
    maps: dict[str, dict[str, bytes]] = {}
    for ws in wb.worksheets:
        if sheets and ws.title not in sheets:
            continue
        if not MAP_ID.match(ws.title):
            errors.append(f"{ws.title}: シート名を地図名（英数字と「_」「-」、64字まで）にしてください")
            continue
        img, w, h, errs = convert_sheet(ws, theme)
        if errs:
            errors.extend(errs)
            continue
        maps[ws.title] = map_files(src.name, ws.title, img, w, h)
    return maps, errors


def size_note(files: dict[str, bytes]) -> str:
    """地図の大きさ（pgm の見出しから読む）"""
    pgm = next(v for k, v in files.items() if k.endswith(".pgm"))
    w, h = map(int, pgm.split(b"\n")[2].split())
    return f"横 {w * RES:g} m x 縦 {h * RES:g} m（{w}x{h} ピクセル）"


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):  # Windows の Git Bash などでも日本語で落ちないように
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description="Excel で描いた部屋から、地図（.pgm と .yaml）を作る。描き方は map/README.md")
    p.add_argument("xlsx", type=Path, help="Excel のファイル（1つのシートが1つの地図。シート名が地図名）")
    p.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"地図を書くフォルダ（既定: {DEFAULT_OUT}）")
    p.add_argument("--sheet", action="append", help="このシートだけ地図にする（何度でも付けられる）")
    p.add_argument("--check", action="store_true", help="書かずに、--out の地図が Excel から作ったものと同じかを確かめる")
    args = p.parse_args(argv)

    if not args.xlsx.is_file():
        print(f"{args.xlsx} がありません", file=sys.stderr)
        return 2
    if not args.out.is_dir():
        print(f"出力フォルダ {args.out} がありません", file=sys.stderr)
        return 2
    maps, errors = build(args.xlsx, args.sheet)
    for e in errors:
        print(e, file=sys.stderr)

    stale = []
    for map_id, files in maps.items():
        if args.check:
            diff = [n for n, data in files.items() if not (args.out / n).is_file() or (args.out / n).read_bytes() != data]
            if diff:
                stale.append(map_id)
                print(f"{map_id}: {', '.join(diff)} が Excel と違います（作り直してください）", file=sys.stderr)
            else:
                print(f"{map_id}: Excel と同じ")
            continue
        for name, data in files.items():
            (args.out / name).write_bytes(data)
        print(f"{map_id}: {size_note(files)} → {args.out}")
    return 1 if errors or stale else 0


if __name__ == "__main__":
    sys.exit(main())
