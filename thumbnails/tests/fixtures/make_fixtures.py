#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Makes the JPEGs `thumbnails/src/tests.rs` decodes: the tests' `halves` (64 x 32, left half
red, right half blue) as CMYK (Pillow writes Adobe's inverted channels, as Photoshop does), as
progressive, and as both. Run it from anywhere: `./thumbnails/tests/fixtures/make_fixtures.py`."""

from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent

img = Image.new("RGB", (64, 32))
for x in range(64):
    for y in range(32):
        img.putpixel((x, y), (255, 0, 0) if x < 32 else (0, 0, 255))
img.convert("CMYK").save(HERE / "cmyk.jpg", quality=95)
img.save(HERE / "progressive.jpg", quality=95, progressive=True)
img.convert("CMYK").save(HERE / "cmyk-progressive.jpg", quality=95, progressive=True)
