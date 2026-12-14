#!/usr/bin/env python3
"""Create/update standalone Agent_Office D200X profile and wire 3_3 profile switcher ring across all D200X profiles."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
PLUGIN_RESOURCES = (
    PROJECT_ROOT / "ulanzi-plugin" / "com.local.agentoffice.ulanziPlugin" / "resources"
)
PLUGIN_ICON = PLUGIN_RESOURCES / "icon.png"
BANNER_PLACEHOLDER = PLUGIN_RESOURCES / "banner_placeholder.png"

DATA_ROOT = Path.home() / "Library" / "Application Support" / "Ulanzi" / "UlanziDeck"
APP_PATH = Path("/Applications/Ulanzi Studio.app")
SKILL_DIR = Path.home() / ".agents" / "skills" / "ulanzi-deck"
ICON_FONT = SKILL_DIR / "assets" / "fonts" / "MaterialIcons-Regular.ttf"
CODEPOINTS = SKILL_DIR / "assets" / "fonts" / "MaterialIcons-Regular.codepoints"

DEVICE_MODEL = "D200X"
PROFILE_NAME = "Agent_Office"
GENERAL_NAME = "General"

PLUGINS = {
    "pages": {"Name": "Pages", "UUID": "com.ulanzi.deck.page", "Version": "1.0"},
    "keylogic": {"Name": "Action Trigger", "UUID": "com.ulanzi.deck.keylogic", "Version": "1.0"},
    "agentoffice": {
        "Name": "Agent Office Deck",
        "UUID": "com.local.agentoffice.plugin",
        "Version": "1.1.0",
    },
    "geminiusage": {
        "Name": "Gemini Usage Monitor",
        "UUID": "com.local.geminiusage.plugin",
        "Version": "1.1.0",
    },
}

DESK_KEY_SLOTS = [
    ("0_0", 0), ("1_0", 1), ("2_0", 2), ("3_0", 3), ("4_0", 4),
    ("0_1", 5), ("1_1", 6), ("2_1", 7), ("3_1", 8), ("4_1", 9),
]


def load_codepoints() -> dict[str, str]:
    cps: dict[str, str] = {}
    if not CODEPOINTS.is_file():
        return cps
    for line in CODEPOINTS.read_text(encoding="utf-8").splitlines():
        if " " in line:
            n, cp = line.split(" ", 1)
            cps[n] = chr(int(cp, 16))
    return cps


def load_label_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for p in (
        "/System/Library/Fonts/SFNS.ttf",
        "/System/Library/Fonts/HelveticaNeue.ttc",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    ):
        if Path(p).is_file():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def render_profile_knob_icon(out_path: Path) -> None:
    cps = load_codepoints()
    size = 196
    r, g, b = (167, 139, 250)  # #A78BFA violet accent
    img = Image.new("RGBA", (size, size), (20, 22, 27, 255))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([8, 8, size - 8, size - 8], radius=24, outline=(r, g, b, 210), width=4)
    if "swap_horiz" in cps and ICON_FONT.is_file():
        f = ImageFont.truetype(str(ICON_FONT), 108)
        d.text((size / 2, size / 2), cps["swap_horiz"], font=f, anchor="mm", fill=(r, g, b, 255))
    else:
        f = load_label_font(42)
        d.text((size / 2, size / 2), "<->", font=f, anchor="mm", fill=(r, g, b, 255))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path)


def render_knob_placeholder(out_path: Path, label: str, accent: tuple[int, int, int]) -> None:
    size = 196
    img = Image.new("RGBA", (size, size), (17, 20, 27, 255))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([8, 8, size - 8, size - 8], radius=24, outline=(*accent, 210), width=4)
    f = load_label_font(34)
    d.text((size / 2, size / 2), label, font=f, anchor="mm", fill=(*accent, 255))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path)


def render_banner_fallback_icon(out_path: Path) -> None:
    if BANNER_PLACEHOLDER.is_file():
        out_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(BANNER_PLACEHOLDER, out_path)
        return
    w, h = 458, 196
    img = Image.new("RGBA", (w, h), (13, 17, 23, 255))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([4, 4, w - 5, h - 5], radius=18, fill=(17, 20, 27, 255), outline=(56, 189, 248, 220), width=3)
    f = load_label_font(28)
    d.text((w / 2, h / 2), "AGENT OFFICE DECK", font=f, anchor="mm", fill=(226, 232, 240, 255))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path)


def make_page_switch_action(target_name: str, target_uuid: str) -> dict:
    return {
        "Action": "com.ulanzi.ulanzideck.page.switch",
        "ActionID": str(uuid.uuid4()),
        "ActionParam": {
            "Profile": target_name,
            "ProfileUUID": target_uuid,
        },
        "LinkedTitle": True,
        "Name": "Switch Profile",
        "Plugin": PLUGINS["pages"],
        "State": 0,
        "ViewParam": [{"Icon": "", "IconRel": "", "Text": ""}],
    }


def make_profile_trigger_encoder(
    left_target: tuple[str, str],
    press_target: tuple[str, str],
    right_target: tuple[str, str],
    icon_abs: Path,
    icon_rel: str,
) -> dict:
    actions = [
        {},  # [0] hold-left
        make_page_switch_action(*left_target),   # [1] left
        make_page_switch_action(*press_target),  # [2] press
        make_page_switch_action(*right_target),  # [3] right
        {},  # [4] hold-right
    ]
    return {
        "Action": "com.ulanzi.ulanzideck.keylogic.trigger",
        "ActionID": str(uuid.uuid4()),
        "ActionParam": {
            "KEY_MULTI_INFO": {
                "Actions": actions,
            }
        },
        "LinkedTitle": True,
        "Name": "Profile",
        "Plugin": PLUGINS["keylogic"],
        "State": 0,
        "ViewParam": [
            {
                "Icon": str(icon_abs).replace("\\", "/"),
                "IconRel": icon_rel,
                "Text": "Profile",
            }
        ],
    }


def app_running() -> bool:
    r = subprocess.run(["pgrep", "-x", "UlanziDeck"], capture_output=True)
    return r.returncode == 0


def app_stop() -> None:
    if not app_running():
        return
    subprocess.run(["osascript", "-e", 'quit app "Ulanzi Studio"'], capture_output=True)
    deadline = time.time() + 5
    while app_running() and time.time() < deadline:
        time.sleep(0.25)
    if app_running():
        subprocess.run(["pkill", "-9", "-x", "UlanziDeck"], capture_output=True)
        time.sleep(1.0)
    if app_running():
        raise RuntimeError("Could not stop Ulanzi Studio; please close it manually and retry.")


def disable_knob_trigger_small_window(device_uuid: str) -> None:
    """Disable Ulanzi Studio's knob-triggered small-window auto-switch for this device."""
    payload = {"knobTriggerSmallWindowOpenArray": [{"device": device_uuid, "open": 0}]}
    try:
        cur = subprocess.run(
            ["defaults", "read", "com.ulanzi.UlanziDeck", "KNOB_TRIGGER_SMALLWINDOW"],
            capture_output=True,
            text=True,
        )
        if cur.returncode == 0 and cur.stdout.strip():
            existing = json.loads(cur.stdout.strip())
            arr = existing.get("knobTriggerSmallWindowOpenArray")
            if isinstance(arr, list):
                updated = False
                for entry in arr:
                    if isinstance(entry, dict) and entry.get("device") == device_uuid:
                        entry["open"] = 0
                        updated = True
                if not updated:
                    arr.append({"device": device_uuid, "open": 0})
                payload = existing
    except Exception:
        pass
    subprocess.run(
        [
            "defaults",
            "write",
            "com.ulanzi.UlanziDeck",
            "KNOB_TRIGGER_SMALLWINDOW",
            "-string",
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        ],
        check=True,
    )


def app_start() -> None:
    subprocess.Popen(["open", "-a", str(APP_PATH)])


def find_setting_path() -> Path:
    for rel in ("config/setting_source.json", "Config/setting_source.json"):
        p = DATA_ROOT / rel
        if p.exists():
            return p
    raise FileNotFoundError(f"setting_source.json not found under {DATA_ROOT}")


def detect_device_uuid(setting_path: Path, profiles_v2: Path, explicit: str = "") -> str:
    candidate = str(explicit or "").strip()
    if candidate:
        return candidate

    try:
        sett = json.loads(setting_path.read_text(encoding="utf-8"))
        devices = sett.get("Devices") or []
        for dev in devices:
            if isinstance(dev, dict) and dev.get("Model") == DEVICE_MODEL and dev.get("CurrentDevice"):
                return str(dev["CurrentDevice"]).strip()
        for dev in devices:
            if isinstance(dev, dict) and dev.get("CurrentDevice"):
                return str(dev["CurrentDevice"]).strip()
    except Exception:
        pass

    if profiles_v2.is_dir():
        for pdir in sorted(profiles_v2.glob("*.ulanziProfile")):
            mpath = pdir / "manifest.json"
            if not mpath.is_file():
                continue
            try:
                m = json.loads(mpath.read_text(encoding="utf-8"))
                dev = m.get("Device") or {}
                if dev.get("Model") == DEVICE_MODEL and dev.get("UUID"):
                    return str(dev["UUID"]).strip()
            except Exception:
                continue

    raise RuntimeError(
        "Could not detect D200X Device UUID; pass --device-uuid or set ULANZI_DEVICE_UUID."
    )


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def discover_profiles(profiles_v2: Path) -> dict[str, tuple[Path, str]]:
    """Return {profile_name: (profile_dir, uuid_stem)} for D200X profiles."""
    found: dict[str, tuple[Path, str]] = {}
    if not profiles_v2.is_dir():
        return found
    for pdir in sorted(profiles_v2.glob("*.ulanziProfile")):
        mpath = pdir / "manifest.json"
        if not mpath.is_file():
            continue
        try:
            m = json.loads(mpath.read_text(encoding="utf-8"))
        except Exception:
            continue
        model = (m.get("Device") or {}).get("Model")
        if model and model != DEVICE_MODEL:
            continue
        name = m.get("Name")
        if name:
            found[name] = (pdir, pdir.stem)
    return found


def build_profile_ring(
    existing: dict[str, tuple[Path, str]], office_uuid: str, retired: set[str] | None = None
) -> list[tuple[str, str]]:
    """Ordered ring of (profile_name, uuid_stem) including Agent_Office and active D200X profiles."""
    skip = retired or set()
    ring: list[tuple[str, str]] = []
    if GENERAL_NAME in existing and GENERAL_NAME not in skip:
        ring.append((GENERAL_NAME, existing[GENERAL_NAME][1]))
    ring.append((PROFILE_NAME, office_uuid))
    for name in sorted(existing):
        if name not in (GENERAL_NAME, PROFILE_NAME) and name not in skip:
            ring.append((name, existing[name][1]))
    return ring


def targets_for_index(
    ring: list[tuple[str, str]], idx: int
) -> tuple[tuple[str, str], tuple[str, str], tuple[str, str]]:
    n = len(ring)
    left_target = ring[(idx - 1) % n]
    right_target = ring[(idx + 1) % n]
    press_target = right_target
    return left_target, press_target, right_target


def update_existing_profile_encoder_only(
    pdir: Path,
    knob_icon_src: Path,
    left_target: tuple[str, str],
    press_target: tuple[str, str],
    right_target: tuple[str, str],
    clear_default_app: bool = False,
) -> None:
    """Update ONLY Encoder 3_3 on existing D200X profiles; optionally clear App='default' so Agent_Office owns global default."""
    mpath = pdir / "manifest.json"
    pm = json.loads(mpath.read_text(encoding="utf-8"))
    if clear_default_app and pm.get("App") == "default":
        pm["App"] = ""
        write_json(mpath, pm)
    page_ids = (pm.get("Pages") or {}).get("Pages") or []
    for pg_id in page_ids:
        pg_dir = pdir / "Profiles" / pg_id
        pg_manifest_path = pg_dir / "manifest.json"
        if not pg_manifest_path.is_file():
            continue
        pg_manifest = json.loads(pg_manifest_path.read_text(encoding="utf-8"))
        img_dir = pg_dir / "Images"
        img_dir.mkdir(parents=True, exist_ok=True)
        knob_file = "knob_3_3_profile.png"
        shutil.copy2(knob_icon_src, img_dir / knob_file)

        controllers = pg_manifest.get("Controllers") or []
        enc_ctrl = next((c for c in controllers if c.get("Type") == "Encoder"), None)
        if enc_ctrl is None:
            enc_ctrl = {"Actions": {}, "Type": "Encoder"}
            controllers.insert(0, enc_ctrl)
            pg_manifest["Controllers"] = controllers
        actions = enc_ctrl.setdefault("Actions", {})
        actions["3_3"] = make_profile_trigger_encoder(
            left_target=left_target,
            press_target=press_target,
            right_target=right_target,
            icon_abs=img_dir / knob_file,
            icon_rel=f"Images/{knob_file}",
        )
        write_json(pg_manifest_path, pg_manifest)


def make_plugin_action(
    action_uuid: str,
    name: str,
    action_param: dict,
    view_param: list[dict],
    plugin_key: str = "agentoffice",
) -> dict:
    return {
        "Action": action_uuid,
        "ActionID": str(uuid.uuid4()),
        "ActionParam": action_param,
        "LinkedTitle": True,
        "Name": name,
        "Plugin": PLUGINS[plugin_key],
        "State": 0,
        "ViewParam": view_param,
    }


def prepare_usage_icon(
    dest_path: Path,
    source_dirs: list[Path | None],
    src_patterns: list[str],
    fallback_label: str,
    accent: tuple[int, int, int],
) -> None:
    for sdir in source_dirs:
        if sdir and sdir.is_dir():
            for pat in src_patterns:
                matches = list((sdir / "Profiles").glob(f"*/Images/{pat}"))
                if matches:
                    dest_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(matches[0], dest_path)
                    return
    gemini_icon = DATA_ROOT / "Plugins" / "com.local.geminiusage.ulanziPlugin" / "resources" / "icon.png"
    if gemini_icon.is_file():
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(gemini_icon, dest_path)
        return
    render_knob_placeholder(dest_path, fallback_label, accent)


def main() -> int:
    parser = argparse.ArgumentParser(description="Create/update standalone Agent_Office D200X profile.")
    parser.add_argument(
        "--no-activate",
        action="store_true",
        help="Do not switch CurrentProfile to Agent_Office after installing it.",
    )
    parser.add_argument(
        "--with-gemini-usage",
        action="store_true",
        help="Optional legacy mode: bind keys 0_2 / 1_2 to standalone Gemini Usage Monitor plugin instead of built-in Usage Monitor.",
    )
    parser.add_argument(
        "--no-usage",
        action="store_true",
        help="Leave keys 0_2 / 1_2 empty instead of binding the built-in Usage Monitor.",
    )
    parser.add_argument(
        "--set-default",
        action="store_true",
        help="Claim App='default' on Agent_Office and clear App='default' from existing profiles.",
    )
    parser.add_argument(
        "--remove-profile",
        action="append",
        default=[],
        help="Optional legacy profile name to remove cleanly (repeatable).",
    )
    parser.add_argument(
        "--keep-antigravity",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--device-uuid",
        default=os.environ.get("ULANZI_DEVICE_UUID", ""),
        help="Target D200X device UUID (auto-detected if omitted).",
    )
    args = parser.parse_args()

    if not PLUGIN_ICON.is_file():
        raise RuntimeError(f"Missing plugin icon: {PLUGIN_ICON}")
    if not BANNER_PLACEHOLDER.is_file():
        raise RuntimeError(f"Missing banner placeholder: {BANNER_PLACEHOLDER}")

    retired = set(args.remove_profile or [])
    if args.keep_antigravity:
        retired.discard("Antigravity_D200X")

    profiles_v2 = DATA_ROOT / "ProfilesV2"
    profiles_v2.mkdir(parents=True, exist_ok=True)
    existing = discover_profiles(profiles_v2)
    old_office_dir, office_uuid = existing.get(PROFILE_NAME, (None, str(uuid.uuid4())))
    antigravity_dir = existing.get("Antigravity_D200X", (None, ""))[0]
    ring = build_profile_ring(existing, office_uuid, retired=retired)
    setting_path = find_setting_path()
    device_uuid = detect_device_uuid(setting_path, profiles_v2, explicit=args.device_uuid)

    app_stop()
    backup = DATA_ROOT.parent / f"{DATA_ROOT.name}_backup_{dt.datetime.now():%Y%m%d_%H%M%S}"
    try:
        shutil.copytree(DATA_ROOT, backup)
    except Exception:
        shutil.rmtree(backup, ignore_errors=True)
        app_start()
        raise
    print(f"BACKUP {backup}")

    final_dir = profiles_v2 / f"{office_uuid}.ulanziProfile"
    staging_dir = profiles_v2 / f".staging-{office_uuid}"
    shutil.rmtree(staging_dir, ignore_errors=True)

    office_idx = next(i for i, (name, _) in enumerate(ring) if name == PROFILE_NAME)
    office_left, office_press, office_right = targets_for_index(ring, office_idx)

    page_guid = str(uuid.uuid4())
    done = False
    try:
        pdir = staging_dir / "Profiles" / page_guid
        img_dir = pdir / "Images"
        img_dir.mkdir(parents=True, exist_ok=True)
        final_imgs = final_dir / "Profiles" / page_guid / "Images"

        def vp(filename: str, text: str = "") -> dict:
            return {
                "Icon": str(final_imgs / filename).replace("\\", "/"),
                "IconRel": f"Images/{filename}",
                "Text": text,
            }

        shutil.copy2(PLUGIN_ICON, img_dir / "desk_default.png")
        shutil.copy2(PLUGIN_ICON, img_dir / "action_default.png")
        shutil.copy2(PLUGIN_ICON, img_dir / "page_prev.png")
        shutil.copy2(PLUGIN_ICON, img_dir / "page_next.png")
        if args.with_gemini_usage and not args.no_usage:
            prepare_usage_icon(
                img_dir / "usage_0_2_5h.png",
                [old_office_dir, antigravity_dir],
                ["usage_0_2_5h.png", "usage_2_0_5h.png", "k3_1.png"],
                "5H",
                (96, 165, 250),
            )
            prepare_usage_icon(
                img_dir / "usage_1_2_weekly.png",
                [old_office_dir, antigravity_dir],
                ["usage_1_2_weekly.png", "usage_2_1_weekly.png", "k4_1.png"],
                "WK",
                (167, 139, 250),
            )
        elif not args.no_usage:
            render_knob_placeholder(img_dir / "usage_0_2_primary.png", "5H", (96, 165, 250))
            render_knob_placeholder(img_dir / "usage_1_2_secondary.png", "WK", (167, 139, 250))
        render_banner_fallback_icon(img_dir / "k3_2.png")
        render_knob_placeholder(img_dir / "knob_2_3_page.png", "PAGE", (56, 189, 248))
        render_profile_knob_icon(img_dir / "knob_3_3_profile.png")
        render_knob_placeholder(img_dir / "knob_4_3_filter.png", "ALL", (52, 211, 153))

        encoder_actions = {
            "2_3": make_plugin_action(
                action_uuid="com.local.agentoffice.plugin.pageknob",
                name="Page",
                action_param={},
                view_param=[vp("knob_2_3_page.png", "P1/1")],
            ),
            "3_3": make_profile_trigger_encoder(
                left_target=office_left,
                press_target=office_press,
                right_target=office_right,
                icon_abs=final_imgs / "knob_3_3_profile.png",
                icon_rel="Images/knob_3_3_profile.png",
            ),
            "4_3": make_plugin_action(
                action_uuid="com.local.agentoffice.plugin.filterknob",
                name="Filter",
                action_param={},
                view_param=[vp("knob_4_3_filter.png", "ALL")],
            ),
        }

        keypad_actions: dict[str, dict] = {}
        for key_id, slot_idx in DESK_KEY_SLOTS:
            keypad_actions[key_id] = make_plugin_action(
                action_uuid="com.local.agentoffice.plugin.desk",
                name=f"Desk {slot_idx + 1}",
                action_param={"slot": slot_idx},
                view_param=[vp("desk_default.png", "")],
            )

        if args.with_gemini_usage and not args.no_usage:
            keypad_actions["0_2"] = make_plugin_action(
                action_uuid="com.local.geminiusage.plugin.status",
                name="5h Remaining",
                action_param={"mode": "gemini"},
                view_param=[vp("usage_0_2_5h.png", "")],
                plugin_key="geminiusage",
            )
            keypad_actions["1_2"] = make_plugin_action(
                action_uuid="com.local.geminiusage.plugin.status",
                name="Weekly",
                action_param={"mode": "weekly"},
                view_param=[vp("usage_1_2_weekly.png", "")],
                plugin_key="geminiusage",
            )
        elif not args.no_usage:
            keypad_actions["0_2"] = make_plugin_action(
                action_uuid="com.local.agentoffice.plugin.usage",
                name="Usage Primary",
                action_param={"slot": "primary"},
                view_param=[vp("usage_0_2_primary.png", "")],
            )
            keypad_actions["1_2"] = make_plugin_action(
                action_uuid="com.local.agentoffice.plugin.usage",
                name="Usage Secondary",
                action_param={"slot": "secondary"},
                view_param=[vp("usage_1_2_secondary.png", "")],
            )

        keypad_actions["2_2"] = make_plugin_action(
            action_uuid="com.local.agentoffice.plugin.action",
            name="Office Action",
            action_param={},
            view_param=[vp("action_default.png", "")],
        )
        keypad_actions["3_2"] = make_plugin_action(
            action_uuid="com.local.agentoffice.plugin.banner",
            name="Office Banner",
            action_param={"SmallViewMode": 2},
            view_param=[vp("k3_2.png", "")],
        )
        keypad_actions["0_3"] = make_plugin_action(
            action_uuid="com.local.agentoffice.plugin.page",
            name="Prev Page",
            action_param={"direction": "prev"},
            view_param=[vp("page_prev.png", "")],
        )
        keypad_actions["1_3"] = make_plugin_action(
            action_uuid="com.local.agentoffice.plugin.page",
            name="Next Page",
            action_param={"direction": "next"},
            view_param=[vp("page_next.png", "")],
        )

        write_json(
            pdir / "manifest.json",
            {
                "Controllers": [
                    {"Actions": encoder_actions, "Type": "Encoder"},
                    {"Actions": keypad_actions, "Type": "Keypad"},
                ],
                "Icon": "",
                "Name": "Agent Office",
            },
        )

        with Image.open(PLUGIN_ICON) as im:
            im.resize((48, 48), Image.Resampling.LANCZOS).save(staging_dir / "icon_profile.png")

        write_json(
            staging_dir / "manifest.json",
            {
                "App": "default" if args.set_default else "",
                "Device": {"Model": DEVICE_MODEL, "UUID": device_uuid},
                "Icon": "icon_profile.png",
                "Name": PROFILE_NAME,
                "Pages": {"Current": page_guid, "Pages": [page_guid]},
                "Version": "2.0",
            },
        )

        if old_office_dir and old_office_dir.exists():
            shutil.rmtree(old_office_dir)
            print(f"REPLACED old profile {old_office_dir.name}")
        staging_dir.rename(final_dir)
        print(
            f"PROFILE {final_dir} (standalone, 3_3->{office_left[0]}/{office_press[0]}/{office_right[0]})"
        )

        knob_src = final_dir / "Profiles" / page_guid / "Images" / "knob_3_3_profile.png"
        for i, (name, _) in enumerate(ring):
            if name == PROFILE_NAME:
                continue
            existing_pdir, _ = existing[name]
            l_tgt, p_tgt, r_tgt = targets_for_index(ring, i)
            update_existing_profile_encoder_only(
                pdir=existing_pdir,
                knob_icon_src=knob_src,
                left_target=l_tgt,
                press_target=p_tgt,
                right_target=r_tgt,
                clear_default_app=bool(args.set_default),
            )
            print(f"UPDATED {name} (Keypad untouched, 3_3->{l_tgt[0]}/{p_tgt[0]}/{r_tgt[0]})")

        for rname in sorted(retired):
            rdir_tuple = existing.get(rname)
            if rdir_tuple and rdir_tuple[0].exists():
                shutil.rmtree(rdir_tuple[0])
                print(f"DELETED retired profile {rname} ({rdir_tuple[0].name})")

        if not args.no_activate:
            sett = json.loads(setting_path.read_text(encoding="utf-8"))
            for dev in sett.get("Devices", []):
                if dev.get("CurrentDevice") == device_uuid:
                    dev["CurrentProfile"] = PROFILE_NAME
            write_json(setting_path, sett)
            print(f"ACTIVATED {PROFILE_NAME!r}")
        else:
            print("NO-ACTIVATE set; CurrentProfile left unchanged")

        disable_knob_trigger_small_window(device_uuid)
        print(f"PREF KNOB_TRIGGER_SMALLWINDOW open=0 for {device_uuid}")
        done = True
    finally:
        if not done:
            shutil.rmtree(staging_dir, ignore_errors=True)
            app_start()

    written_mtime = (final_dir / "manifest.json").stat().st_mtime_ns
    app_start()
    resaved = False
    for _ in range(20):
        time.sleep(1)
        m = final_dir / "manifest.json"
        if m.exists() and m.stat().st_mtime_ns != written_mtime:
            resaved = True
            break
    cur = next(
        (
            d.get("CurrentProfile")
            for d in json.loads(setting_path.read_text(encoding="utf-8")).get("Devices", [])
            if d.get("CurrentDevice") == device_uuid
        ),
        None,
    )
    running = app_running()
    status = "OK" if (running and resaved) else "UNCONFIRMED"
    print(f"VERIFY running={running} app_resaved_profile={resaved} current={cur!r} -> {status}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
