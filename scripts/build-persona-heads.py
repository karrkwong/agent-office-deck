#!/usr/bin/env python3
"""Extract clean transparent head sprites (26x24 sm, 36x34 lg, 44x40 xl) from emp_0..3_working."""
from __future__ import annotations

import zlib
from collections import deque
from pathlib import Path
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
RAW_DIR = PROJECT_ROOT / "assets" / "art" / "raw"
TILES_DIR = PROJECT_ROOT / "assets" / "art" / "tiles"
SCRATCH_CHECK = PROJECT_ROOT / ".cache" / "heads_clean_check.png"

SM_W, SM_H = 26, 24
LG_W, LG_H = 36, 34
XL_W, XL_H = 44, 40


def load_400_raw_rgba(name: str) -> Image.Image | None:
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        p = RAW_DIR / f"{name}{ext}"
        if p.is_file():
            with Image.open(p) as im:
                rgb = im.convert("RGB")
                w, h = rgb.size
                side = min(w, h)
                if w != h:
                    left = (w - side) // 2
                    top = (h - side) // 2
                    rgb = rgb.crop((left, top, left + side, top + side))
                    w = h = side
                crop_box = (int(0.08 * w), int(0.06 * h), int(0.92 * w), int(0.90 * h))
                cropped = rgb.crop(crop_box)
                return cropped.resize((400, 400), Image.Resampling.LANCZOS).convert("RGBA")
    return None


def extract_clean_head(
    emp_img: Image.Image,
    empty_img: Image.Image,
    *,
    x0: int = 94,
    x1: int = 148,
    y0: int = 30,
    y1: int = 72,
    seed_abs_x: int = 118,
    seed_abs_y: int = 56,
    search_r: int = 8,
) -> Image.Image:
    ep = empty_img.load()
    ip = emp_img.load()

    w_box, h_box = x1 - x0 + 1, y1 - y0 + 1
    mask = [[False] * w_box for _ in range(h_box)]

    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            d = sum(abs(ip[x, y][c] - ep[x, y][c]) for c in range(3))
            if d > 38:
                mask[y - y0][x - x0] = True

    # Find seed nearest face center
    seed_x, seed_y = seed_abs_x - x0, seed_abs_y - y0
    start = None
    for r in range(search_r):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                nx, ny = seed_x + dx, seed_y + dy
                if 0 <= nx < w_box and 0 <= ny < h_box and mask[ny][nx]:
                    start = (nx, ny)
                    break
            if start:
                break
        if start:
            break

    if start is None:
        raise RuntimeError("Could not find foreground face pixel near seed")

    # 8-connected BFS to keep only the head connected component
    vis = [[False] * w_box for _ in range(h_box)]
    q = deque([start])
    vis[start[1]][start[0]] = True
    xs, ys = [], []

    while q:
        cx, cy = q.popleft()
        xs.append(cx)
        ys.append(cy)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dx == 0 and dy == 0:
                    continue
                nx, ny = cx + dx, cy + dy
                if 0 <= nx < w_box and 0 <= ny < h_box and not vis[ny][nx] and mask[ny][nx]:
                    vis[ny][nx] = True
                    q.append((nx, ny))

    cut = Image.new("RGBA", (w_box, h_box), (0, 0, 0, 0))
    cp = cut.load()
    for px, py in zip(xs, ys):
        r, g, b, _ = ip[x0 + px, y0 + py]
        cp[px, py] = (r, g, b, 255)

    return cut.crop((min(xs), min(ys), max(xs) + 1, max(ys) + 1))


def scale_onto_canvas(head: Image.Image, target_w: int, target_h: int) -> Image.Image:
    cw, ch = head.size
    scale = min(target_w / cw, target_h / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    scaled = head.resize((nw, nh), Image.Resampling.LANCZOS)

    # Harden alpha for crisp pixel edges while keeping interior rich shading
    sp = scaled.load()
    for y in range(nh):
        for x in range(nw):
            r, g, b, a = sp[x, y]
            if a >= 110:
                sp[x, y] = (r, g, b, 255)
            else:
                sp[x, y] = (0, 0, 0, 0)

    # Strip trailing dark neutral chair-backrest corner in bottom-right of silhouette
    for y in range(int(nh * 0.68), nh):
        for x in range(int(nw * 0.74), nw):
            r, g, b, a = sp[x, y]
            if a > 0 and max(r, g, b) < 76 and (max(r, g, b) - min(r, g, b)) < 18:
                sp[x, y] = (0, 0, 0, 0)

    canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    ox = (target_w - nw) // 2
    oy = target_h - nh  # bottom-aligned so chin sits cleanly on shoulders
    canvas.alpha_composite(scaled, (ox, oy))
    return canvas


def main() -> int:
    empty_img = Image.open(TILES_DIR / "desk_empty.png").convert("RGBA")
    raw_empty_400 = load_400_raw_rgba("desk_empty")
    check = Image.new("RGBA", (240, 145), (20, 28, 43, 255))

    for idx in range(4):
        emp_img = Image.open(TILES_DIR / f"emp_{idx}_working.png").convert("RGBA")
        tight = extract_clean_head(emp_img, empty_img)

        sm = scale_onto_canvas(tight, SM_W, SM_H)
        lg = scale_onto_canvas(tight, LG_W, LG_H)

        raw_emp_400 = load_400_raw_rgba(f"emp_{idx}_working")
        if raw_emp_400 is not None and raw_empty_400 is not None:
            tight_xl = extract_clean_head(
                raw_emp_400,
                raw_empty_400,
                x0=188,
                x1=296,
                y0=60,
                y1=144,
                seed_abs_x=236,
                seed_abs_y=112,
                search_r=16,
            )
        else:
            tight_xl = tight
        xl = scale_onto_canvas(tight_xl, XL_W, XL_H)

        sm_bytes = sm.tobytes()
        lg_bytes = lg.tobytes()
        xl_bytes = xl.tobytes()
        assert len(sm_bytes) == SM_W * SM_H * 4
        assert len(lg_bytes) == LG_W * LG_H * 4
        assert len(xl_bytes) == XL_W * XL_H * 4

        (TILES_DIR / f"head_{idx}_sm.rgba.z").write_bytes(zlib.compress(sm_bytes, level=6))
        (TILES_DIR / f"head_{idx}_lg.rgba.z").write_bytes(zlib.compress(lg_bytes, level=6))
        (TILES_DIR / f"head_{idx}_xl.rgba.z").write_bytes(zlib.compress(xl_bytes, level=6))

        check.alpha_composite(xl, (idx * 60 + 8, 6))
        check.alpha_composite(lg, (idx * 60 + 12, 54))
        check.alpha_composite(sm, (idx * 60 + 17, 100))
        print(
            f"Built head_{idx}_sm ({(TILES_DIR / f'head_{idx}_sm.rgba.z').stat().st_size}B), "
            f"lg ({(TILES_DIR / f'head_{idx}_lg.rgba.z').stat().st_size}B), "
            f"xl ({(TILES_DIR / f'head_{idx}_xl.rgba.z').stat().st_size}B)"
        )

    SCRATCH_CHECK.parent.mkdir(parents=True, exist_ok=True)
    check.save(SCRATCH_CHECK)
    print(f"Saved inspection sheet -> {SCRATCH_CHECK}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
