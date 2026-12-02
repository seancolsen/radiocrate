#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "pillow>=11.0.0",
#   "pyyaml>=6.0.0",
# ]
# ///
"""
Draw the sample collection's album covers into `covers/`.

These are *not* the real album covers, which are someone else's artwork. Each
one is an original abstract design — gradients and simple shapes, with the
album's title and artist set in plain text — drawn so that the six read as six
different albums at a glance, each with its own dominant color.

Which albums get a cover, and the file each is written to, come from the
`cover.file` entries in `collection.yaml`; how each is drawn is in `DESIGNS`
below, keyed by that file name. The format follows the file's extension. The
covers are committed, so this only needs running after changing a design.

The output is deterministic: every "random" choice comes from a generator
seeded with the file name, and nothing time- or machine-dependent goes into the
files, so running this twice writes the same bytes (for a given Pillow).
"""

import random
import sys
from collections.abc import Callable
from pathlib import Path

import yaml
from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = Path(__file__).resolve().parent
DEFINITION = SCRIPT_DIR / "collection.yaml"

SIZE = 600
JPEG_QUALITY = 80

RGB = tuple[int, int, int]


def lerp(a: RGB, b: RGB, t: float) -> RGB:
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))  # type: ignore[return-value]


def vertical_gradient(top: RGB, bottom: RGB) -> Image.Image:
    image = Image.new("RGB", (SIZE, SIZE))
    draw = ImageDraw.Draw(image)
    for y in range(SIZE):
        draw.line([(0, y), (SIZE, y)], fill=lerp(top, bottom, y / (SIZE - 1)))
    return image


# Designs ---------------------------------------------------------------------
# Each takes a seeded random generator and returns the artwork, without text.


def rings(rng: random.Random) -> Image.Image:
    """Concentric rings in warm yellows, off-center."""
    image = vertical_gradient((255, 214, 64), (240, 160, 20))
    draw = ImageDraw.Draw(image)
    cx, cy = rng.randint(220, 380), rng.randint(180, 300)
    palette = [(255, 236, 120), (250, 190, 40), (230, 120, 20), (255, 250, 200)]
    for i, radius in enumerate(range(420, 20, -40)):
        draw.ellipse(
            [cx - radius, cy - radius, cx + radius, cy + radius],
            fill=palette[i % len(palette)],
        )
    return image


def stripes(rng: random.Random) -> Image.Image:
    """Diagonal stripes of uneven width in magentas and pinks."""
    image = Image.new("RGB", (SIZE, SIZE), (200, 30, 120))
    draw = ImageDraw.Draw(image)
    palette = [(235, 80, 160), (150, 10, 90), (250, 170, 210), (200, 30, 120)]
    x = -SIZE
    i = 0
    while x < SIZE * 2:
        width = rng.choice([30, 50, 80, 120])
        draw.polygon(
            [(x, 0), (x + width, 0), (x + width - SIZE, SIZE), (x - SIZE, SIZE)],
            fill=palette[i % len(palette)],
        )
        x += width
        i += 1
    return image


def dots(rng: random.Random) -> Image.Image:
    """A grid of dots of varying size over a deep blue gradient."""
    image = vertical_gradient((10, 20, 70), (30, 70, 160))
    draw = ImageDraw.Draw(image)
    step = 50
    for gy in range(step // 2, SIZE, step):
        for gx in range(step // 2, SIZE, step):
            radius = rng.choice([3, 6, 10, 16])
            shade = rng.choice([(120, 170, 255), (200, 220, 255), (60, 110, 220)])
            draw.ellipse(
                [gx - radius, gy - radius, gx + radius, gy + radius], fill=shade
            )
    return image


def blocks(rng: random.Random) -> Image.Image:
    """Overlapping translucent rectangles over a crimson gradient."""
    image = vertical_gradient((200, 20, 40), (90, 0, 20)).convert("RGBA")
    for _ in range(9):
        layer = Image.new("RGBA", image.size)
        draw = ImageDraw.Draw(layer)
        x, y = rng.randint(-100, 450), rng.randint(-100, 400)
        w, h = rng.randint(120, 320), rng.randint(80, 260)
        color = rng.choice([(255, 120, 100), (255, 200, 180), (120, 0, 30)])
        draw.rectangle([x, y, x + w, y + h], fill=(*color, 110))
        image = Image.alpha_composite(image, layer)
    return image.convert("RGB")


def triangles(rng: random.Random) -> Image.Image:
    """A field of triangles in greens."""
    image = vertical_gradient((20, 110, 60), (5, 50, 30))
    draw = ImageDraw.Draw(image)
    palette = [(60, 180, 90), (130, 220, 120), (10, 80, 45), (200, 245, 170)]
    step = 100
    for row, y in enumerate(range(0, SIZE, step)):
        for x in range(-step, SIZE + step, step):
            if rng.random() < 0.55:
                offset = step // 2 if row % 2 else 0
                left = x + offset
                draw.polygon(
                    [(left, y + step), (left + step // 2, y), (left + step, y + step)],
                    fill=rng.choice(palette),
                )
    return image


def bars(rng: random.Random) -> Image.Image:
    """Flat vertical bars in purples: no gradients, so it stays small as a PNG."""
    image = Image.new("RGB", (SIZE, SIZE), (70, 20, 110))
    draw = ImageDraw.Draw(image)
    palette = [(120, 50, 180), (170, 110, 220), (45, 10, 80), (210, 170, 240)]
    x = 0
    while x < SIZE:
        width = rng.choice([20, 40, 60, 90])
        top = rng.randint(0, 300)
        draw.rectangle([x, top, x + width - 1, SIZE], fill=rng.choice(palette))
        x += width
    return image


DESIGNS: dict[str, Callable[[random.Random], Image.Image]] = {
    "sgt-pepper.jpg": rings,
    "velvet-underground.jpg": stripes,
    "dark-side.jpg": dots,
    "rumours.jpg": blocks,
    "thriller.jpg": triangles,
    "purple-rain.png": bars,
}


# Text ------------------------------------------------------------------------


def wrap(draw: ImageDraw.ImageDraw, text: str, font, width: int) -> list[str]:
    lines: list[str] = []
    for word in text.split():
        if lines and draw.textlength(f"{lines[-1]} {word}", font=font) <= width:
            lines[-1] += f" {word}"
        else:
            lines.append(word)
    return lines


def caption(image: Image.Image, title: str, artist: str) -> None:
    """Set the title and artist in a dark band across the bottom."""
    draw = ImageDraw.Draw(image)
    title_font = ImageFont.load_default(size=40)
    artist_font = ImageFont.load_default(size=26)
    margin = 32
    lines = wrap(draw, title, title_font, SIZE - 2 * margin)
    band = 48 * len(lines) + 34 + 2 * margin
    draw.rectangle([0, SIZE - band, SIZE, SIZE], fill=(20, 20, 24))
    y = SIZE - band + margin
    for line in lines:
        draw.text((margin, y), line, font=title_font, fill=(245, 245, 245))
        y += 48
    draw.text((margin, y), artist, font=artist_font, fill=(190, 190, 195))


def make_covers() -> None:
    definition = yaml.safe_load(DEFINITION.read_text())
    albums = [a for a in definition["albums"] if "cover" in a]
    missing = [
        a["cover"]["file"]
        for a in albums
        if Path(a["cover"]["file"]).name not in DESIGNS
    ]
    if missing:
        sys.exit(f"Error: no design for {', '.join(missing)}")

    for album in albums:
        path = SCRIPT_DIR / album["cover"]["file"]
        rng = random.Random(path.name)
        image = DESIGNS[path.name](rng)
        caption(image, album["title"], album["album_artist"])
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix.lower() == ".png":
            image.save(path, "PNG", optimize=True)
        else:
            image.save(path, "JPEG", quality=JPEG_QUALITY, optimize=True)
        print(
            f"✓ {path.relative_to(SCRIPT_DIR)}  ({path.stat().st_size / 1024:.0f} KiB)"
        )


if __name__ == "__main__":
    make_covers()
