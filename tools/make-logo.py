"""Build the Jarvis logo set from the source artwork (run with computer-runtime/venv/Scripts/python.exe).

Source: build/logo-source.webp — the glowing "J" emblem on black.

Writes phone/logo.png (512, on black: the phone page's icon), dist/logo_withoutbackground.png (512, transparent),
build/icon.png (256) and build/icon.ico (multi-size) for electron-builder, and dist/icon.ico for the
app's own windows.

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


def main() -> None:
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
