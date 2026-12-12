#!/usr/bin/env python3
"""Build 820x196 Panoramic Break Room (Lounge) PNG & zlib-compressed RGBA buffer for D200X 3_2 viewport."""
from __future__ import annotations

import math
import zlib
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
RAW_DIR = PROJECT_ROOT / "assets" / "art" / "raw"
TILES_DIR = PROJECT_ROOT / "assets" / "art" / "tiles"

W, H = 820, 196
PW, PH = 410, 98  # 2x crisp pixel canvas


def try_load_raw_lounge() -> Image.Image | None:
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        p = RAW_DIR / f"lounge_bg{ext}"
        if p.is_file():
            with Image.open(p) as im:
                return im.convert("RGB")
    return None


def crop_and_resize_lounge(im: Image.Image) -> Image.Image:
    sw, sh = im.size
    left = int(round(sw * 0.008))
    right = int(round(sw * 0.992))
    top = int(round(sh * 0.352))
    bottom = int(round(sh * 0.770))
    im = im.crop((left, top, right, bottom))
    resized = im.resize((W, H), Image.Resampling.LANCZOS)
    return ImageEnhance.Sharpness(resized).enhance(1.18)


def build_procedural_lounge() -> Image.Image:
    """High-craft 16-bit dark-mode indie pixel-art break room (229x98 scaled 2x to 458x196)."""
    im = Image.new("RGBA", (PW, PH), (13, 17, 23, 255))
    d = ImageDraw.Draw(im)

    # 1. Back wall + quilted navy acoustic panels + wood wainscoting (matching desk_empty palette)
    d.rectangle([0, 0, PW - 1, 6], fill=(16, 21, 32, 255))
    d.rectangle([0, 7, PW - 1, 8], fill=(56, 70, 94, 255))   # top trim rail
    d.rectangle([0, 9, PW - 1, 46], fill=(33, 43, 62, 255))  # upper quilted wall

    for px in range(4, PW - 16, 16):
        d.rounded_rectangle([px, 11, px + 13, 26], radius=2, fill=(40, 52, 74, 255), outline=(26, 34, 50, 255))
        d.rounded_rectangle([px, 28, px + 13, 43], radius=2, fill=(38, 49, 70, 255), outline=(26, 34, 50, 255))

    # Warm oak wainscoting & baseboard
    d.rectangle([0, 46, PW - 1, 47], fill=(138, 90, 54, 255))
    d.rectangle([0, 48, PW - 1, 56], fill=(82, 52, 30, 255))
    d.rectangle([0, 57, PW - 1, 58], fill=(42, 24, 13, 255))

    # 2. Checkered dark-slate office floor (y: 59..97)
    for y in range(59, PH):
        for x in range(PW):
            tx = x // 8
            ty = (y - 59) // 6
            is_alt = (tx + ty) % 2 == 0
            if y >= 74:
                # Subtle warm corridor tint along y >= 74
                col = (29, 36, 49, 255) if is_alt else (24, 30, 41, 255)
            else:
                col = (24, 31, 43, 255) if is_alt else (20, 26, 36, 255)
            im.putpixel((x, y), col)

    # Cozy round woven rug under sofa/coffee table (x: 112..164, y: 58..74)
    d.ellipse([112, 58, 164, 74], fill=(48, 38, 56, 255), outline=(88, 66, 98, 255))
    d.ellipse([116, 60, 160, 72], fill=(58, 45, 68, 255))

    # 3. Zone 1 (Left, x: 4..66): Coffee Bar + Espresso Machine + Water Cooler + Barstools
    # Hanging warm pendant lamp
    d.line([(26, 0), (26, 12)], fill=(71, 85, 105, 255))
    d.polygon([(20, 16), (32, 16), (29, 12), (23, 12)], fill=(217, 119, 6, 255))
    d.rectangle([23, 16, 29, 17], fill=(253, 224, 71, 255))
    # Wall shelf with mugs & coffee canister
    d.rectangle([8, 22, 42, 24], fill=(112, 71, 41, 255))
    d.rectangle([10, 17, 14, 21], fill=(226, 232, 240, 255))
    d.rectangle([16, 17, 20, 21], fill=(56, 189, 248, 255))
    d.rectangle([32, 16, 38, 21], fill=(180, 83, 9, 255))

    # Bar counter
    d.rectangle([4, 42, 48, 45], fill=(148, 98, 58, 255))  # oak top
    d.rectangle([5, 45, 47, 58], fill=(88, 55, 32, 255))   # front cabinet
    d.rectangle([4, 58, 48, 60], fill=(42, 24, 13, 255))   # shadow
    # Espresso machine on counter
    d.rectangle([10, 30, 24, 42], fill=(148, 163, 184, 255))
    d.rectangle([11, 31, 23, 35], fill=(203, 213, 225, 255))
    d.rectangle([13, 36, 21, 41], fill=(30, 41, 59, 255))
    d.rectangle([16, 38, 18, 41], fill=(241, 245, 249, 255))  # cup slot
    d.rectangle([20, 32, 22, 33], fill=(52, 211, 153, 255))  # power LED
    # Hand-pour kettle & cups
    d.rectangle([30, 36, 36, 42], fill=(71, 85, 105, 255))
    d.rectangle([38, 39, 41, 42], fill=(248, 250, 252, 255))
    # Barstools
    for sx in (36, 46):
        d.rectangle([sx - 4, 54, sx + 4, 56], fill=(148, 98, 58, 255))
        d.rectangle([sx - 1, 56, sx + 1, 64], fill=(71, 85, 105, 255))
        d.rectangle([sx - 3, 64, sx + 3, 65], fill=(51, 65, 85, 255))

    # Water cooler (x: 52..63, y: 26..60)
    d.rounded_rectangle([53, 25, 62, 37], radius=2, fill=(56, 189, 248, 255), outline=(125, 211, 252, 255))
    d.rectangle([55, 27, 57, 34], fill=(186, 230, 253, 255))
    d.rectangle([52, 37, 63, 60], fill=(226, 232, 240, 255))
    d.rectangle([52, 37, 63, 39], fill=(248, 250, 252, 255))
    d.rectangle([54, 43, 61, 47], fill=(148, 163, 184, 255))
    d.rectangle([55, 44, 56, 46], fill=(59, 130, 246, 255))
    d.rectangle([59, 44, 60, 46], fill=(239, 68, 68, 255))

    # 4. Zone 2 (Mid-left, x: 70..108): Round Oak Cafe Table + Donuts + Chairs
    # Back & side chairs
    d.rectangle([71, 49, 77, 57], fill=(51, 65, 85, 255))
    d.rectangle([97, 49, 103, 57], fill=(51, 65, 85, 255))
    # Round oak table
    d.ellipse([75, 53, 99, 63], fill=(138, 90, 54, 255), outline=(77, 47, 26, 255))
    d.ellipse([77, 54, 97, 61], fill=(154, 102, 62, 255))
    d.rectangle([86, 63, 88, 70], fill=(42, 24, 13, 255))
    d.rectangle([82, 70, 92, 72], fill=(51, 65, 85, 255))
    # Donut plate & coffee cups on table
    d.ellipse([83, 55, 91, 59], fill=(241, 245, 249, 255))
    d.rectangle([85, 56, 87, 57], fill=(244, 114, 182, 255))  # pink glazed donut
    d.rectangle([88, 56, 90, 57], fill=(217, 119, 6, 255))    # caramel donut
    d.rectangle([79, 57, 81, 59], fill=(248, 250, 252, 255))

    # 5. Zone 3 (Mid-right, x: 112..162): Plush Terracotta Sofa + Floor Lamp + Coffee Table
    # Floor lamp
    d.rectangle([114, 28, 115, 62], fill=(100, 116, 139, 255))
    d.rectangle([112, 62, 117, 64], fill=(71, 85, 105, 255))
    d.polygon([(110, 28), (119, 28), (117, 21), (112, 21)], fill=(245, 158, 11, 255))
    d.rectangle([112, 28, 117, 29], fill=(254, 240, 138, 255))
    # Sofa (plush warm terracotta-brown)
    d.rounded_rectangle([120, 42, 158, 60], radius=3, fill=(146, 64, 46, 255), outline=(92, 36, 24, 255))
    d.rectangle([124, 49, 154, 57], fill=(176, 84, 62, 255))  # seat cushion
    d.rectangle([120, 47, 124, 59], fill=(124, 50, 35, 255))  # left armrest
    d.rectangle([154, 47, 158, 59], fill=(124, 50, 35, 255))  # right armrest
    # Throw pillow
    d.rounded_rectangle([125, 45, 131, 51], radius=1, fill=(251, 191, 36, 255))
    # Low coffee table
    d.rectangle([128, 62, 148, 66], fill=(138, 90, 54, 255))
    d.rectangle([128, 66, 148, 68], fill=(77, 47, 26, 255))
    d.rectangle([130, 68, 132, 71], fill=(42, 24, 13, 255))
    d.rectangle([144, 68, 146, 71], fill=(42, 24, 13, 255))

    # 6. Zone 4 (Right, x: 164..206): Arcade Cabinet + Night Window + Treadmill + Plant
    # Starry night city window (x: 180..204, y: 12..40)
    d.rectangle([180, 12, 204, 40], fill=(10, 18, 38, 255), outline=(71, 85, 105, 255))
    d.line([(192, 12), (192, 40)], fill=(51, 65, 85, 255))
    d.line([(180, 26), (204, 26)], fill=(51, 65, 85, 255))
    # City skyline silhouette inside window
    d.rectangle([181, 30, 186, 39], fill=(22, 34, 60, 255))
    d.rectangle([187, 27, 191, 39], fill=(28, 42, 72, 255))
    d.rectangle([194, 29, 199, 39], fill=(22, 34, 60, 255))
    d.rectangle([200, 32, 203, 39], fill=(28, 42, 72, 255))
    for wx, wy in ((183, 32), (189, 30), (189, 34), (196, 32), (201, 35)):
        im.putpixel((wx, wy), (253, 224, 71, 255))

    # Mini Retro Arcade Cabinet (x: 164..178, y: 28..62)
    d.rectangle([164, 28, 178, 62], fill=(59, 32, 92, 255), outline=(30, 18, 52, 255))
    d.rectangle([165, 29, 177, 33], fill=(236, 72, 153, 255))  # neon marquee
    d.rectangle([166, 36, 176, 46], fill=(15, 23, 42, 255))   # screen bezel (game rendered live)
    d.rectangle([164, 47, 178, 50], fill=(71, 85, 105, 255))  # control deck
    d.rectangle([167, 46, 168, 47], fill=(239, 68, 68, 255))  # joystick ball
    d.rectangle([173, 47, 174, 48], fill=(34, 211, 238, 255)) # button

    # Compact Treadmill (x: 184..204, y: 48..64)
    d.rectangle([185, 48, 187, 61], fill=(71, 85, 105, 255))  # upright post
    d.rectangle([184, 45, 191, 49], fill=(30, 41, 59, 255))   # console
    d.rectangle([185, 46, 189, 47], fill=(56, 189, 248, 255)) # readout glow
    d.rectangle([185, 59, 204, 63], fill=(30, 41, 59, 255))   # running deck
    d.rectangle([187, 60, 202, 62], fill=(51, 65, 85, 255))   # belt

    # Monstera plant next to door (x: 202..209, y: 44..60)
    d.rectangle([203, 54, 207, 60], fill=(148, 90, 52, 255))
    d.ellipse([201, 45, 209, 55], fill=(22, 163, 74, 255))
    d.ellipse([203, 47, 207, 52], fill=(74, 222, 128, 255))

    # 7. Far-Right Sliding Glass Exit Door Frame (x: 208..226, y: 28..74)
    d.rectangle([208, 28, 226, 74], fill=(15, 23, 42, 255), outline=(100, 116, 139, 255))
    d.rectangle([209, 29, 225, 31], fill=(51, 65, 85, 255))   # track rail
    d.rectangle([215, 24, 219, 27], fill=(30, 41, 59, 255))   # overhead beacon housing

    # 8. Warm radial lamp glow overlay (soft cozy atmosphere)
    glow = Image.new("RGBA", (PW, PH), (0, 0, 0, 0))
    gp = glow.load()
    lamps = [
        (26, 22, 34, (251, 191, 36), 34),
        (114, 28, 36, (251, 191, 36), 36),
        (171, 40, 22, (168, 85, 247), 24),
    ]
    for lx, ly, rad, (cr, cg, cb), max_a in lamps:
        r2 = rad * rad
        for y in range(max(0, ly - rad), min(PH, ly + rad)):
            for x in range(max(0, lx - rad), min(PW, lx + rad)):
                d2 = (x - lx) ** 2 + (y - ly) ** 2
                if d2 < r2:
                    a = int(max_a * (1.0 - math.sqrt(d2) / rad) ** 1.6)
                    if a > 0:
                        pr, pg, pb, pa = gp[x, y]
                        gp[x, y] = (cr, cg, cb, min(90, pa + a))
    im = Image.alpha_composite(im, glow)

    return im.resize((W, H), Image.Resampling.NEAREST).convert("RGB")


def main() -> int:
    TILES_DIR.mkdir(parents=True, exist_ok=True)
    raw = try_load_raw_lounge()
    if raw is not None:
        img = crop_and_resize_lounge(raw)
        src_mode = "raw AI panorama"
    else:
        img = build_procedural_lounge()
        src_mode = "procedural 16-bit panorama"

    rgba_bytes = img.convert("RGBA").tobytes()
    rgba_z_path = TILES_DIR / "lounge_bg.rgba.z"
    rgba_z_path.write_bytes(zlib.compress(rgba_bytes, level=6))

    png_path = TILES_DIR / "lounge_bg.png"
    img.quantize(
        colors=128,
        method=Image.Quantize.MEDIANCUT,
        dither=Image.Dither.FLOYDSTEINBERG,
    ).save(png_path, format="PNG", optimize=True)

    print(
        f"Built lounge_bg ({src_mode}): {png_path} ({png_path.stat().st_size / 1024:.1f} KB), "
        f"{rgba_z_path} ({rgba_z_path.stat().st_size / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
