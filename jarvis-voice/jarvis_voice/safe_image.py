"""Opening a picture whose bytes come from outside (an attachment, a file the user points at, a
model's answer) with Pillow, with limits set BEFORE anything is decoded.

Pillow 13.0.0 is flagged (CVE-2026-137940) and no fixed release is out, so the library is kept and
what reaches its decoders is narrowed:

    size     the bytes are capped before Pillow sees them;
    format   only the decoders named are tried (`Image.open(formats=...)`): PNG, JPEG and WebP by
             default. The many other formats Pillow can read (TIFF, ICO, PSD, PCX, TGA, EPS ...)
             are never tried, whatever the file's name says;
    pixels   the size in the header is checked before the pixels are read (Image.open only reads
             the header), and Pillow's own "decompression bomb" warning is an error here.

The engine's own screenshots do not come through here: they are made on this PC by the engine.
This narrows the surface; it does not repair a fault inside the PNG, JPEG or WebP decoders themselves.
"""

from __future__ import annotations

import io
import warnings
from typing import Any

FORMATS = ("PNG", "JPEG", "WEBP")
MAX_PIXELS = 70_000_000        # a 64-megapixel phone photo passes; a header that claims more is refused
MAX_BYTES = 32 * 1024 * 1024


class UnsafeImage(ValueError):
    """The bytes are too many, not one of the allowed formats, or claim too many pixels."""


def open_outside(raw: Any, *, formats: tuple[str, ...] = FORMATS, max_bytes: int = MAX_BYTES, max_pixels: int = MAX_PIXELS) -> Any:
    """A PIL image over `raw` (header read, pixels not yet), or UnsafeImage. The caller closes it."""
    from PIL import Image

    if not isinstance(raw, (bytes, bytearray, memoryview)):
        raise UnsafeImage("not bytes")
    if len(raw) > max_bytes:
        raise UnsafeImage("too many bytes")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            picture = Image.open(io.BytesIO(bytes(raw)), formats=list(formats))
    except UnsafeImage:
        raise
    except Exception as error:  # noqa: BLE001 - not one of the allowed formats, or a header Pillow refuses
        raise UnsafeImage(type(error).__name__) from None
    try:
        width, height = picture.size
        if width <= 0 or height <= 0 or width * height > max_pixels:
            raise UnsafeImage("too many pixels")
        if str(picture.format or "").upper() not in formats:
            raise UnsafeImage("format not allowed")
    except Exception:
        picture.close()
        raise
    return picture
