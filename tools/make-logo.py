"""Build the Jarvis logo set from the source artwork (run with computer-runtime/venv/Scripts/python.exe).

Source: build/logo-source.webp — the glowing "J" emblem on black.

Writes phone/logo.png (512, on black: the phone page's icon), dist/logo_withoutbackground.png (512, transparent),
build/icon.png (256) and build/icon.ico (multi-size) for electron-builder, and dist/icon.ico for the
app's own windows.

With --mac it writes only the macOS files and leaves the set above alone (PKG-05):
build/icon.icns (16 to 1024 px, from the 1254 px source; electron-builder.yml mac.icon) and the
menu-bar template image electron/assets/trayTemplate.png (18 px) and trayTemplate@2x.png (36 px):
a plain ring with a "J" in black on transparency, which macOS tints for a light or dark menu bar
(electron/platform/tray.js). The emblem itself is too detailed to read at menu-bar size, so the
glyph is drawn, after its shape: the outer ring and the letter.

The emblem is light on black, so the transparent version takes its alpha from the brightness
(black = clear, glow = partly clear). Small icon sizes (48 px and under) use a tighter crop —
the "J" and its inner ring — because the outer detail turns to noise at that size.
"""
from __future__ import annotations

import os
import sys

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = os.path.join(ROOT, "build", "logo-source.webp")

# In source pixels (1254 x 1254): centre and half-width of each square crop.
FULL = (624, 595, 590)   # the whole emblem
TIGHT = (627, 585, 372)  # the "J" and the rings right around it
SMALL_MAX = 48
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]


def crop(src: Image.Image, box: tuple[int, int, int], size: int) -> Image.Image:
    cx, cy, half = box
    return src.crop((cx - half, cy - half, cx + half, cy + half)).resize((size, size), Image.LANCZOS)


def clear_black(img: Image.Image) -> Image.Image:
    """Black background -> transparent, keeping the glow (colour un-multiplied so it stays bright)."""
    rgb = np.asarray(img.convert("RGB")).astype(np.float32) / 255.0
    alpha = np.clip(rgb.max(axis=2) * 1.35, 0.0, 1.0)
    colour = np.where(alpha[..., None] > 0, rgb / np.maximum(alpha[..., None], 1e-4), 0.0)
    out = np.dstack([np.clip(colour, 0.0, 1.0), alpha])
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def rounded(img: Image.Image) -> Image.Image:
    """Icon tile: the artwork on black with rounded corners."""
    size = img.size[0]
    scale = 4
    from PIL import ImageDraw

    mask = Image.new("L", (size * scale, size * scale), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size * scale - 1, size * scale - 1], radius=int(size * scale * 0.2), fill=255)
    tile = img.convert("RGBA")
    tile.putalpha(mask.resize((size, size), Image.LANCZOS))
    return tile


def icon(src: Image.Image, size: int) -> Image.Image:
    return rounded(crop(src, TIGHT if size <= SMALL_MAX else FULL, size))


# macOS icon grid: the tile is 824 of 1024 px, centred, with the corner radius Apple's template uses.
MAC_CANVAS = 1024
MAC_TILE = 824
MAC_RADIUS = 0.225
TRAY_SIZES = {"trayTemplate.png": 18, "trayTemplate@2x.png": 36}


def mac_icon(src: Image.Image) -> Image.Image:
    from PIL import ImageDraw

    tile = crop(src, FULL, MAC_TILE).convert("RGBA")
    scale = 4
    mask = Image.new("L", (MAC_TILE * scale, MAC_TILE * scale), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, MAC_TILE * scale - 1, MAC_TILE * scale - 1], radius=int(MAC_TILE * scale * MAC_RADIUS), fill=255)
    tile.putalpha(mask.resize((MAC_TILE, MAC_TILE), Image.LANCZOS))
    canvas = Image.new("RGBA", (MAC_CANVAS, MAC_CANVAS), (0, 0, 0, 0))
    offset = (MAC_CANVAS - MAC_TILE) // 2
    canvas.paste(tile, (offset, offset), tile)
    return canvas


def tray_template(size: int) -> Image.Image:
    """A ring with a "J" inside, black on transparent, drawn 8x larger and scaled down for smooth edges."""
    from PIL import ImageDraw

    k = 8
    n = size * k
    u = n / 36.0  # drawn on a 36-unit grid
    mask = Image.new("L", (n, n), 0)
    d = ImageDraw.Draw(mask)
    d.ellipse([1.5 * u, 1.5 * u, 34.5 * u, 34.5 * u], outline=255, width=round(3 * u))
    # The letter: a top bar, the stem, and the hook at the bottom left.
    d.rectangle([12 * u, 9 * u, 25 * u, 12 * u], fill=255)
    d.rectangle([19 * u, 9 * u, 22.5 * u, 21 * u], fill=255)
    d.arc([10 * u, 13 * u, 22.5 * u, 27 * u], start=0, end=180, fill=255, width=round(3.5 * u))
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.putalpha(mask)
    return out


def main_mac() -> None:
    src = Image.open(SOURCE).convert("RGB")
    build = os.path.join(ROOT, "build")
    mac_icon(src).save(os.path.join(build, "icon.icns"), format="ICNS")
    assets = os.path.join(ROOT, "electron", "assets")
    os.makedirs(assets, exist_ok=True)
    for name, size in TRAY_SIZES.items():
        tray_template(size).save(os.path.join(assets, name))
    print("macOS icon set written:", os.path.join(build, "icon.icns"), assets)


def main() -> None:
    if "--mac" in sys.argv[1:]:
        return main_mac()
    src = Image.open(SOURCE).convert("RGB")
    dist = os.path.join(ROOT, "dist")
    build = os.path.join(ROOT, "build")
    crop(src, FULL, 512).save(os.path.join(ROOT, "phone", "logo.png"))
    clear_black(crop(src, FULL, 512)).save(os.path.join(dist, "logo_withoutbackground.png"))
    icon(src, 256).save(os.path.join(build, "icon.png"))
    frames = [icon(src, size) for size in sorted(ICO_SIZES, reverse=True)]
    # build/ is for the installer; dist/ travels inside the app, where the windows take their icon from.
    for folder in (build, dist):
        frames[0].save(os.path.join(folder, "icon.ico"), format="ICO", append_images=frames[1:], sizes=[(f.size[0], f.size[0]) for f in frames])
    print("logo set written:", dist, build)


if __name__ == "__main__":
    sys.exit(main())
