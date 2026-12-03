#!/usr/bin/env python3
"""Draw misc/cornix.vil as misc/cornix-keymap.svg with keymap-drawer.

Usage: python3 misc/cornix_keymap_svg.py   (needs `uv`, runs keymap-drawer via uvx)
"""

import json
import re
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
VIL = HERE / "cornix.vil"
SVG = HERE / "cornix-keymap.svg"

LAYER_NAMES = ["Base", "Nav", "Num", "Sym", "Misc"]

# Physical layout, in key units, traced from Vial's Cornix view.
# Key order: rows 0-2 left (outer -> inner) then right (inner -> outer),
# then bottom row: left extras, left thumbs, right thumbs, right extras.
STAGGER = [0, 0, -0.25, -0.5, -0.25, 0]  # left columns 0..5 (outer -> inner)
RIGHT_X0 = 8.5  # x of the right half's inner column


def mirror_x(x):
    return RIGHT_X0 + 5 - x


def physical_layout():
    keys = []
    for row in range(3):
        keys += [{"x": c, "y": row + STAGGER[c]} for c in range(6)]
        keys += [{"x": mirror_x(c), "y": row + STAGGER[c]} for c in reversed(range(6))]
    left_extras = [(0, 3), (1, 3), (2, 2.75)]
    left_thumbs = [(3.5, 3.15, 0), (4.6, 3.2, 10), (5.6, 3.5, 25)]
    keys += [{"x": x, "y": y} for x, y in left_extras]
    keys += [{"x": x, "y": y, "r": r, "rx": x + 0.5, "ry": y + 0.5} for x, y, r in left_thumbs]
    for x, y, r in reversed(left_thumbs):
        mx = mirror_x(x)
        keys.append({"x": mx, "y": y, "r": -r, "rx": mx + 0.5, "ry": y + 0.5})
    keys += [{"x": mirror_x(x), "y": y} for x, y in reversed(left_extras)]
    return {"layouts": {"LAYOUT": {"layout": keys}}}


def vil_positions(layout):
    """Keycodes from one .vil layer, in physical_layout() order."""
    keys = []
    for row in range(4):
        left, right = layout[row][:6], layout[row + 4][:6]
        keys += left + list(reversed(right))
    return keys


BASIC = {
    "TAB": "Tab", "ESCAPE": "Esc", "BSPACE": "Bksp", "ENTER": "Enter", "SPACE": "Space",
    "LSHIFT": "Shift", "RSHIFT": "Shift", "LCTRL": "Ctrl", "RCTRL": "Ctrl",
    "LALT": "Alt", "RALT": "Alt", "LGUI": "Cmd", "RGUI": "Cmd", "CAPSLOCK": "Caps",
    "SCOLON": ";", "QUOTE": "'", "COMMA": ",", "DOT": ".", "SLASH": "/", "GRAVE": "`",
    "MINUS": "-", "EQUAL": "=", "LBRACKET": "[", "RBRACKET": "]", "BSLASH": "\\",
    "LEFT": "←", "RIGHT": "→", "UP": "↑", "DOWN": "↓",
    "HOME": "Home", "END": "End", "PGUP": "PgUp", "PGDOWN": "PgDn",
    "MPRV": "Prev", "MPLY": "Play", "MNXT": "Next", "MUTE": "Mute",
    "VOLD": "Vol−", "VOLU": "Vol+", "BRID": "Bri−", "BRIU": "Bri+",
    "BTN3": "MB3", "BTN4": "MB4", "BTN5": "MB5",
}
SHIFTED = {
    "GRAVE": "~", "MINUS": "_", "EQUAL": "+", "LBRACKET": "{", "RBRACKET": "}", "BSLASH": "|",
    "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*",
    "9": "(", "0": ")", "COMMA": "<", "DOT": ">", "SCOLON": ":",
}
MOD_FN = {  # QMK modifier wrappers -> label prefix
    "LSFT": "Shift", "LCTL": "Ctrl", "RCTL": "Ctrl", "LALT": "Alt", "LGUI": "Cmd",
    "SGUI": "Cmd+Shift", "LCG": "Cmd+Ctrl",
}
MOD_TAP = {"ALL_T": "Hyper", "RALT_T": "Alt", "LALT_T": "Alt", "LGUI_T": "Cmd", "LCTL_T": "Ctrl"}
NAMED = {"USER00": "BT0", "USER01": "BT1", "USER02": "BT2", "USER05": "BT Clear"}
LINE_CHARS = 6  # widest legend line that fits a key


def wrap_combo(text):
    """Break 'Cmd+Shift+3' after '+' so each line fits the key width."""
    lines = [""]
    for part in re.findall(r"[^+]+\+?|\+", text):
        if lines[-1] and len(lines[-1]) + len(part) > LINE_CHARS:
            lines.append("")
        lines[-1] += part
    return "\n".join(lines)


def basic(code):
    name = code.removeprefix("KC_")
    return BASIC.get(name, name)


def label(code, tap_dance):
    if code == "KC_TRNS":
        return {"t": "▽", "type": "trans"}
    if code in ("KC_NO", -1):
        return ""
    if code in NAMED:
        return NAMED[code]
    if m := re.fullmatch(r"MO\((\d)\)", code):
        return LAYER_NAMES[int(m[1])]
    if m := re.fullmatch(r"TD\((\d+)\)", code):
        tap, hold = tap_dance[int(m[1])][:2]
        return {"t": basic(tap), "h": basic(hold)}
    if m := re.fullmatch(r"(\w+_T)\((\w+)\)", code):
        return {"t": basic(m[2]), "h": MOD_TAP.get(m[1], m[1])}
    if m := re.fullmatch(r"(\w+)\((\w+)\)", code):
        inner = m[2].removeprefix("KC_")
        if m[1] == "LSFT" and inner in SHIFTED:
            return SHIFTED[inner]
        return wrap_combo(f"{MOD_FN.get(m[1], m[1])}+{basic(m[2])}")
    return basic(code)


def main():
    vil = json.loads(VIL.read_text())
    layers = {}
    for i, name in enumerate(LAYER_NAMES):
        layers[name] = [label(c, vil["tap_dance"]) for c in vil_positions(vil["layout"][i])]
    # Mark the key held to reach each layer.
    base = vil_positions(vil["layout"][0])
    for i, name in enumerate(LAYER_NAMES[1:], start=1):
        pos = base.index(f"MO({i})")
        layers[name][pos] = {"type": "held"}

    with tempfile.TemporaryDirectory() as tmp:
        info, keymap = Path(tmp, "info.json"), Path(tmp, "keymap.yaml")
        info.write_text(json.dumps(physical_layout()))
        keymap.write_text(json.dumps({"layers": layers}, ensure_ascii=False))  # JSON is valid YAML
        subprocess.run(
            ["uvx", "--from", "keymap-drawer", "keymap", "draw", "-j", str(info), "-o", str(SVG), str(keymap)],
            check=True,
        )
    print(f"wrote {SVG}")


if __name__ == "__main__":
    main()
