#!/usr/bin/env python3
"""Derive Xueer platform icon resources from the canonical logo.

The tracked ``apps/desktop/build/icon_1024.png`` file is the brand source of
truth. This script preserves that file and emits:

  apps/desktop/build/icon.iconset/  - all macOS iconset sizes
  apps/desktop/build/icon.icns      - via `iconutil`, or Pillow without it
  apps/desktop/build/icon.ico       - multi-size Windows application icon
  apps/desktop/build/icon.png       - 512px Windows/Linux package icon
  apps/desktop/build/tray-icon-mac.png - transparent macOS template icon

Run: python3 scripts/make-icon.py
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "apps" / "desktop" / "build"
SOURCE = BUILD / "icon_1024.png"

BASE = 1024

# Windows resolves the nearest entry for each surface: the taskbar, the Alt-Tab
# switcher, Explorer and the title bar all end up between 16 and 48 px. Every
# step is authored so a taskbar entry is never a 256px downscale that averages
# the mark away.
WINDOWS_ICON_SIZES = [
    (16, 16),
    (20, 20),
    (24, 24),
    (32, 32),
    (40, 40),
    (48, 48),
    (64, 64),
    (96, 96),
    (128, 128),
    (256, 256),
]

# macOS menu bar icons are template images: the system tints the opaque pixels
# and ignores colour. The application icon is a light tile with a darker mark,
# so the tile has to be dropped instead of being tinted into a solid block.
TRAY_MARK_SOLID = 60.0
TRAY_MARK_EDGE = 200.0
TRAY_MARK_SIZE = 768
TRAY_MARK_INSET = 128


def smoothstep(edge0: float, edge1: float, value: float) -> float:
    if edge0 == edge1:
        return 0.0 if value < edge0 else 1.0
    t = (value - edge0) / (edge1 - edge0)
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def tray_mark_template(master: Image.Image) -> Image.Image:
    """Return the mark alone, as a transparent monochrome template image."""
    luminance = master.convert("L")
    alpha = luminance.point(
        lambda value: round(255 * (1.0 - smoothstep(TRAY_MARK_SOLID, TRAY_MARK_EDGE, value)))
    )
    alpha = Image.composite(alpha, Image.new("L", master.size, 0), master.getchannel("A"))
    bounds = alpha.getbbox()
    if bounds is None:
        raise ValueError("canonical logo does not contain a mark to use as a tray template")

    mark = Image.new("RGBA", master.size, (0, 0, 0, 0))
    mark.putalpha(alpha)
    mark = mark.crop(bounds).resize((TRAY_MARK_SIZE, TRAY_MARK_SIZE), Image.LANCZOS)

    template = Image.new("RGBA", master.size, (0, 0, 0, 0))
    template.paste(mark, (TRAY_MARK_INSET, TRAY_MARK_INSET), mark)
    return template


def main() -> None:
    if not SOURCE.is_file():
        raise FileNotFoundError(f"canonical logo is missing: {SOURCE}")

    with Image.open(SOURCE) as source:
        master = source.convert("RGBA")
    if master.size != (BASE, BASE):
        raise ValueError(
            f"canonical logo must be {BASE}x{BASE}, got {master.width}x{master.height}"
        )

    BUILD.mkdir(parents=True, exist_ok=True)
    windows_icon = BUILD / "icon.ico"
    master.save(
        windows_icon,
        format="ICO",
        sizes=WINDOWS_ICON_SIZES,
    )
    package_icon = BUILD / "icon.png"
    master.resize((512, 512), Image.LANCZOS).save(package_icon)

    tray_icon_mac = tray_mark_template(master)
    tray_icon_mac_path = BUILD / "tray-icon-mac.png"
    tray_icon_mac.save(tray_icon_mac_path)

    iconset = BUILD / "icon.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    iconset.mkdir()
    sizes = [16, 32, 128, 256, 512]
    for sz in sizes:
        master.resize((sz, sz), Image.LANCZOS).save(iconset / f"icon_{sz}x{sz}.png")
        master.resize((sz * 2, sz * 2), Image.LANCZOS).save(
            iconset / f"icon_{sz}x{sz}@2x.png"
        )

    icns = BUILD / "icon.icns"
    iconutil = shutil.which("iconutil")
    if iconutil is not None:
        subprocess.run(
            [iconutil, "-c", "icns", str(iconset), "-o", str(icns)], check=True
        )
        icns_source = "iconutil"
    else:
        # `iconutil` only ships with macOS. Pillow writes the same container, so
        # a Windows or Linux checkout still refreshes the macOS icon instead of
        # leaving a stale file behind.
        master.save(icns, format="ICNS")
        icns_source = "pillow"

    print(f"used {SOURCE}")
    print(f"wrote {windows_icon}")
    print(f"wrote {package_icon}")
    print(f"wrote {tray_icon_mac_path}")
    print(f"wrote {icns} (via {icns_source})")


if __name__ == "__main__":
    main()
