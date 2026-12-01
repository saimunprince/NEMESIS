"""Generate the Jarvis logo set with Pillow (run with computer-runtime/venv/Scripts/python.exe).

Writes dist/logo.png (512, dark disc), dist/logo_withoutbackground.png (512, transparent),
build/icon.png (256) and build/icon.ico (multi-size) for electron-builder.
Design: a cyan ring with a gap at the top-right, a bright core dot, and a thin orbit — reads as
"J" + orb at small sizes without depending on a font.
"""
from __future__ import annotations

import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CYAN = (34, 211, 238, 255)
CORE = (236, 254, 255, 255)
BG = (7, 11, 16, 255)


def render(size: int, background: bool) -> Image.Image:
    s = size * 4  # supersample
    img = Image.new("RGBA", (s, s), BG if background else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = s / 2
    r = s * 0.36
    w = s * 0.075
    # ring with a gap (the "J" hook opening) from -70° to +20°
    d.arc([cx - r, cy - r, cx + r, cy + r], start=20, end=290, fill=CYAN, width=int(w))
    # J stem: a short bar dropping from the ring's right end, curling inward
    x0 = cx + r * math.cos(math.radians(20))
    y0 = cy + r * math.sin(math.radians(20))
    d.line([(x0, y0), (x0, cy + r * 0.55)], fill=CYAN, width=int(w))
    d.arc([x0 - r * 0.42, cy + r * 0.13, x0, cy + r * 0.97], start=0, end=180, fill=CYAN, width=int(w))
    # glow + core
    glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gr = s * 0.13
    gd.ellipse([cx - gr, cy - gr, cx + gr, cy + gr], fill=(34, 211, 238, 160))
    glow = glow.filter(ImageFilter.GaussianBlur(s * 0.05))
    img.alpha_composite(glow)
    cr = s * 0.055
    d = ImageDraw.Draw(img)
    d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=CORE)
    # thin orbit
    orr = s * 0.46
    d.arc([cx - orr, cy - orr, cx + orr, cy + orr], start=110, end=250, fill=(34, 211, 238, 120), width=max(2, int(s * 0.012)))
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    dist = os.path.join(ROOT, "dist")
    build = os.path.join(ROOT, "build")
    os.makedirs(build, exist_ok=True)
    render(512, True).save(os.path.join(dist, "logo.png"))
    render(512, False).save(os.path.join(dist, "logo_withoutbackground.png"))
    render(256, True).save(os.path.join(build, "icon.png"))
    icon = render(256, True)
    icon.save(os.path.join(build, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("logo set written:", dist, build)


if __name__ == "__main__":
    sys.exit(main())
