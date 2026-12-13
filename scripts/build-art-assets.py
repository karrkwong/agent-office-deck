#!/usr/bin/env python3
"""Post-process raw AI-generated cubicle artwork into compact 200x200 PNG tiles."""
from __future__ import annotations

import zlib
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
RAW_DIR = PROJECT_ROOT / "assets" / "art" / "raw"
TILES_DIR = PROJECT_ROOT / "assets" / "art" / "tiles"

TILE_SIZE = 200
PERSONA_COUNT = 4
STATES = ("working", "approval", "done", "error")

STATE_WASH = {
    "approval": ((245, 158, 11), 0.10),
    "error": ((220, 38, 38), 0.07),
}


def load_rgb(name: str) -> Image.Image:
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        p = RAW_DIR / f"{name}{ext}"
        if p.is_file():
            with Image.open(p) as im:
                return im.convert("RGB")
    raise FileNotFoundError(f"Missing raw image for {name} under {RAW_DIR}")


def try_load_rgb(name: str) -> Image.Image | None:
    try:
        return load_rgb(name)
    except FileNotFoundError:
        return None


def make_left_monitor_mask(width: int, height: int) -> Image.Image:
    """Create horizontal feather mask covering left monitor + desk lamp + smoke (0..43.6% width)."""
    start_x = int(width * 0.422)
    end_x = int(width * 0.436)
    span = max(1, end_x - start_x)
    row = bytearray(width)
    for x in range(width):
        if x < start_x:
            row[x] = 255
        elif x < end_x:
            row[x] = int(255 * (1.0 - (x - start_x) / span))
        else:
            row[x] = 0
    strip = Image.frombytes("L", (width, 1), bytes(row))
    return strip.resize((width, height), Image.Resampling.NEAREST)


def make_monitor_off_mask(width: int, height: int, has_keyboard_hands: bool) -> Image.Image:
    """Create a contoured feathered mask over the Joby monitor, bezel glow, and desk/keyboard spill."""
    sx = width / 1024.0
    sy = height / 1024.0

    def pt(x: int, y: int) -> tuple[int, int]:
        return (int(round(x * sx)), int(round(y * sy)))

    if not has_keyboard_hands:
        # Contoured around emp_0_done's raised fist (x>=449, y=340..374) & sleeve (x>=469, y=374..432),
        # while sweeping the unhanded keyboard clean of green glow.
        poly_ref = [
            (287, 322),
            (310, 298),
            (462, 340),
            (445, 342),
            (445, 373),
            (460, 376),
            (466, 386),
            (466, 428),
            (486, 444),
            (486, 520),
            (436, 545),
            (354, 546),
            (313, 514),
            (313, 480),
            (287, 464),
        ]
    else:
        # Contoured around working poses' sleeves (x>=462 at y=432), left fingertips (x>=448 at y=444..472),
        # and right hand (x>=506 at y>=480).
        poly_ref = [
            (287, 322),
            (310, 298),
            (478, 355),
            (478, 412),
            (460, 432),
            (445, 443),
            (445, 471),
            (484, 480),
            (484, 522),
            (436, 545),
            (354, 546),
            (313, 514),
            (313, 480),
            (287, 464),
        ]

    mask = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon([pt(x, y) for x, y in poly_ref], fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=max(1.0, 2.0 * sx)))

    # Clamp strictly left of raised fist / keyboard fingertips so skin and outlines never clip.
    mp = mask.load()
    if not has_keyboard_hands:
        y0, y1 = int(336 * sy), int(376 * sy)
        x_lim = int(448 * sx)
        x_scan_start, x_scan_end = int(445 * sx), min(width, int(460 * sx))
    else:
        y0, y1 = int(442 * sy), int(474 * sy)
        x_lim = int(447 * sx)
        x_scan_start, x_scan_end = int(444 * sx), min(width, int(460 * sx))

    fade_span = max(1.0, 3.0 * sx)
    for y in range(max(0, y0), min(height, y1)):
        for x in range(max(0, x_scan_start), x_scan_end):
            if x >= x_lim:
                mp[x, y] = 0
            else:
                cap = int(255 * (x_lim - x) / fade_span)
                if mp[x, y] > cap:
                    mp[x, y] = cap

    return mask


def _suppress_finger_cyan_spill(img: Image.Image) -> Image.Image:
    """Neutralize residual cyan monitor bounce on dark keyboard keys right under the left fingertips."""
    w, h = img.size
    sx, sy = w / 1024.0, h / 1024.0
    out = img.copy()
    px = out.load()
    for y in range(max(0, int(440 * sy)), min(h, int(476 * sy))):
        for x in range(max(0, int(444 * sx)), min(w, int(464 * sx))):
            r, g, b = px[x, y]
            if b > r + 14 and g > r + 6 and r < 125:
                gray = int(0.45 * r + 0.35 * g + 0.20 * b)
                px[x, y] = (
                    int(0.35 * r + 0.65 * gray),
                    int(0.35 * g + 0.65 * gray),
                    int(0.25 * b + 0.75 * (gray + 6)),
                )
    return out


def turn_off_monitor(src: Image.Image, desk_empty: Image.Image, has_keyboard_hands: bool) -> Image.Image:
    """Composite the powered-off matte Joby monitor from desk_empty onto src."""
    w, h = src.size
    empty_resized = desk_empty.resize((w, h), Image.Resampling.LANCZOS) if desk_empty.size != (w, h) else desk_empty
    mask = make_monitor_off_mask(w, h, has_keyboard_hands=has_keyboard_hands)
    composited = Image.composite(empty_resized, src, mask)
    if has_keyboard_hands:
        composited = _suppress_finger_cyan_spill(composited)
    return composited


def synthesize_state_from_working(base_working: Image.Image, anchor_state: Image.Image, state: str) -> Image.Image:
    """Blend left monitor/lamp lighting from anchor_state onto base_working + apply subtle ambient wash."""
    w, h = base_working.size
    anchor_resized = anchor_state.resize((w, h), Image.Resampling.LANCZOS) if anchor_state.size != (w, h) else anchor_state
    mask = make_left_monitor_mask(w, h)
    blended = Image.composite(anchor_resized, base_working, mask)
    if state in STATE_WASH:
        rgb, alpha = STATE_WASH[state]
        wash = Image.new("RGB", (w, h), rgb)
        blended = Image.blend(blended, wash, alpha)
    return blended


def make_idle_variant(working_img: Image.Image) -> Image.Image:
    """Create a cozy dimmed resting variant for pinned idle desks."""
    dimmed = ImageEnhance.Brightness(working_img).enhance(0.76)
    cool_tint = Image.new("RGB", dimmed.size, (15, 23, 42))
    return Image.blend(dimmed, cool_tint, 0.14)


def make_bottom_vignette(size: int = TILE_SIZE) -> Image.Image:
    """Dark gradient across bottom y=150..200 so SVG nameplate has crisp contrast."""
    overlay = Image.new("RGBA", (size, size), (9, 13, 20, 0))
    alpha_band = Image.new("L", (1, size), 0)
    y_start = 150
    for y in range(y_start, size):
        frac = (y - y_start) / max(1, (size - 1 - y_start))
        alpha_band.putpixel((0, y), int(190 * (frac ** 1.15)))
    alpha_full = alpha_band.resize((size, size), Image.Resampling.NEAREST)
    overlay.putalpha(alpha_full)
    return overlay


VIGNETTE_200 = make_bottom_vignette(TILE_SIZE)


def process_and_save(img: Image.Image, out_name: str) -> tuple[Path, int]:
    w, h = img.size
    side = min(w, h)
    if w != h:
        left = (w - side) // 2
        top = (h - side) // 2
        img = img.crop((left, top, left + side, top + side))
        w = h = side

    # Smart zoom-crop (84% x 84%) so character & monitor fill the 200x200 LCD sharply
    crop_box = (int(0.08 * w), int(0.06 * h), int(0.92 * w), int(0.90 * h))
    cropped = img.crop(crop_box)
    resized = cropped.resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS)
    sharpened = ImageEnhance.Sharpness(resized).enhance(1.18).convert("RGBA")

    composited = Image.alpha_composite(sharpened, VIGNETTE_200).convert("RGB")
    rgba_bytes = composited.convert("RGBA").tobytes()
    rgba_z_path = TILES_DIR / f"{out_name}.rgba.z"
    rgba_z_path.write_bytes(zlib.compress(rgba_bytes, level=6))

    quantized = composited.quantize(
        colors=128,
        method=Image.Quantize.MEDIANCUT,
        dither=Image.Dither.FLOYDSTEINBERG,
    )

    out_path = TILES_DIR / f"{out_name}.png"
    quantized.save(out_path, format="PNG", optimize=True)
    return out_path, out_path.stat().st_size


def main() -> int:
    TILES_DIR.mkdir(parents=True, exist_ok=True)
    results: list[tuple[str, int]] = []

    desk_empty = load_rgb("desk_empty")
    p, sz = process_and_save(desk_empty, "desk_empty")
    results.append((p.name, sz))

    anchor_states = {st: load_rgb(f"emp_0_{st}") for st in STATES}

    for i in range(PERSONA_COUNT):
        working = load_rgb(f"emp_{i}_working")
        for st in STATES:
            raw_pose = try_load_rgb(f"emp_{i}_{st}")
            if st == "done":
                if raw_pose is not None:
                    tile_src = turn_off_monitor(raw_pose, desk_empty, has_keyboard_hands=False)
                else:
                    tile_src = turn_off_monitor(working, desk_empty, has_keyboard_hands=True)
            elif raw_pose is not None:
                tile_src = raw_pose
            else:
                tile_src = synthesize_state_from_working(working, anchor_states[st], st)
            out_p, out_sz = process_and_save(tile_src, f"emp_{i}_{st}")
            results.append((out_p.name, out_sz))

        idle_src = try_load_rgb(f"emp_{i}_idle") or make_idle_variant(
            turn_off_monitor(working, desk_empty, has_keyboard_hands=True)
        )
        idle_p, idle_sz = process_and_save(idle_src, f"emp_{i}_idle")
        results.append((idle_p.name, idle_sz))

    total_kb = sum(sz for _, sz in results) / 1024.0
    print(f"Built {len(results)} art tiles into {TILES_DIR} (total {total_kb:.1f} KB):")
    for name, sz in results:
        print(f"  - {name:20s} {sz / 1024.0:5.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
