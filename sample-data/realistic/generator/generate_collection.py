#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "mutagen>=1.47.0",
#   "numpy>=2.0.0",
#   "pillow>=11.0.0",
#   "pyyaml>=6.0.0",
#   "soundfile>=0.13.0",
# ]
# ///
"""
Build the realistic sample collection described by `collection.yaml`.

Every track in the definition becomes a FLAC file carrying that track's real
metadata and exactly as much audio as the real recording runs for — but the
audio itself is digital silence, so no copyrighted recording is reproduced and
a full-length album costs the repository a few dozen kilobytes. FLAC stores a
run of identical samples as a constant subframe, which is why silence collapses
to roughly a tenth of a kilobyte per second.

An album with a `cover` also gets its cover art: written into the album's
directory, embedded in every track as a FLAC PICTURE block, or both, as its
entry says. Each cover starts from the real one, committed at full size in
`covers/originals/`, and is scaled down to `COVER_SIZE` square and re-encoded
in the format its entry names, so that the collection doesn't carry several
copies of a megabyte-sized scan.

Only what belongs in a file's tags is written here. The ratings and play logs
that `collection.yaml` also carries are the user's own data rather than the
file's, and are loaded into the database by other means.
"""

import io
import shutil
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import yaml
from mutagen.flac import FLAC, Picture
from PIL import Image, ImageCms

from layout import relative_path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFINITION = SCRIPT_DIR / "collection.yaml"
COLLECTION_DIR = SCRIPT_DIR.parent / "collection"

# The size, in pixels square, every cover is written at, unless a folder copy
# asks to be smaller.
COVER_SIZE = 600
# What Pillow calls each cover format, by the name a cover entry gives it, and
# by the extension a folder copy may have.
FORMATS = {"jpeg": "JPEG", "png": "PNG"}
EXTENSIONS = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG"}
MIME_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png"}
# Bits per pixel, as the PICTURE block records it, by Pillow image mode.
DEPTHS = {"L": 8, "P": 8, "RGB": 24, "RGBA": 32}
# The ID3v2 APIC picture type that FLAC borrows: 3 is "Cover (front)".
FRONT_COVER = 3
JPEG_QUALITY = 80
# A PNG cover is reduced to this many colors: a photograph in full color would
# weigh half a megabyte at 600px, in every one of its album's tracks.
PNG_COLORS = 256

# Silence is written a chunk at a time so that an eight-minute track never has
# to exist in memory as a whole array of samples.
CHUNK_SECONDS = 30


def parse_duration(text: str) -> int:
    """Convert a `mm:ss` duration into a whole number of seconds."""
    minutes, seconds = text.split(":")
    return int(minutes) * 60 + int(seconds)


def track_path(template: str, album: dict, track: dict) -> Path:
    """Resolve a track's location under the collection root."""
    return COLLECTION_DIR / relative_path(template, album, track)


def write_silence(path: Path, seconds: int, audio: dict) -> None:
    """Write a FLAC file of `seconds` of silence, per the `audio` settings."""
    subtype = f"PCM_{audio['bit_depth']}"
    sample_rate = audio["sample_rate"]
    channels = audio["channels"]
    chunk = np.zeros((CHUNK_SECONDS * sample_rate, channels), dtype=np.int16)

    path.parent.mkdir(parents=True, exist_ok=True)
    with sf.SoundFile(
        path,
        mode="w",
        samplerate=sample_rate,
        channels=channels,
        subtype=subtype,
        format="FLAC",
    ) as flac:
        remaining = seconds * sample_rate
        while remaining > 0:
            flac.write(chunk[: min(remaining, len(chunk))])
            remaining -= len(chunk)


def cover_format(cover: dict) -> str:
    """The Pillow format an album's cover is written in: JPEG unless it says."""
    name = cover.get("format", "jpeg")
    try:
        return FORMATS[name]
    except KeyError:
        sys.exit(f"Error: unsupported cover format {name!r}")


def open_original(cover: dict) -> Image.Image:
    """The album's real cover, as committed, in plain sRGB.

    An original may carry a color profile, which a re-encoded copy doesn't, so
    its pixels are converted to sRGB first; an original without one is taken
    to be sRGB already. The originals' extensions aren't to be trusted (one
    `.jpg` is a WebP), so Pillow goes by the content.
    """
    path = SCRIPT_DIR / cover["file"]
    if not path.exists():
        sys.exit(f"Error: no cover image at {path}")
    with Image.open(path) as image:
        image.load()
        profile = image.info.get("icc_profile")
        if profile:
            return ImageCms.profileToProfile(
                image,
                ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                ImageCms.createProfile("sRGB"),
                outputMode="RGB",
            )
        return image.convert("RGB")


def encode_cover(original: Image.Image, size: int, image_format: str) -> bytes:
    """The cover scaled to `size` pixels square, encoded as `image_format`.

    Nothing time- or machine-dependent goes into the bytes, so the same
    original makes the same file every time (for a given Pillow), and a
    rebuild leaves the collection unchanged.
    """
    image = original.resize((size, size), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    if image_format == "JPEG":
        image.save(out, "JPEG", quality=JPEG_QUALITY, optimize=True)
    else:
        image = image.quantize(PNG_COLORS, method=Image.Quantize.MEDIANCUT)
        image.save(out, "PNG", optimize=True)
    return out.getvalue()


def cover_picture(data: bytes) -> Picture:
    """Build the FLAC PICTURE block that embeds an encoded cover."""
    with Image.open(io.BytesIO(data)) as image:
        picture = Picture()
        picture.type = FRONT_COVER
        picture.mime = MIME_TYPES[image.format]
        picture.desc = ""
        picture.width, picture.height = image.size
        picture.depth = DEPTHS[image.mode]
        picture.colors = len(image.getpalette() or []) // 3 if image.mode == "P" else 0
        picture.data = data
    return picture


def write_folder_cover(
    album_dir: Path, cover: dict, original: Image.Image, image_format: str
) -> Path:
    """Put the album's cover in its directory, under the name its entry gives.

    It's written at `COVER_SIZE`, unless `folder_size` asks for it smaller. The
    name's extension has to match the cover's format, so that a scanner going
    by extension isn't misled.
    """
    target = album_dir / cover["folder"]
    if EXTENSIONS.get(target.suffix.lower()) != image_format:
        sys.exit(f"Error: {target.name} can't hold a {image_format} cover")
    size = cover.get("folder_size", COVER_SIZE)
    target.write_bytes(encode_cover(original, size, image_format))
    return target


def write_tags(
    path: Path, album: dict, track: dict, track_total: int, picture: Picture | None
) -> None:
    """Tag a generated file with the track's real metadata.

    Tags that hold several values — ARTIST, GENRE — get one Vorbis comment per
    value rather than one delimited string, which is how the scanner expects to
    find a track credited to more than one artist. A track falls back to its
    album's artists and genres unless it names its own. A `picture`, if
    given, is embedded as the file's only PICTURE block.
    """
    tags = FLAC(path)
    tags["title"] = track["title"]
    tags["artist"] = track.get("artists", album["artists"])
    tags["genre"] = track.get("genres", album["genres"])
    tags["album"] = album["title"]
    tags["albumartist"] = album["album_artist"]
    tags["date"] = str(album["year"])
    tags["tracknumber"] = str(track["number"])
    tags["tracktotal"] = str(track_total)
    if picture is not None:
        tags.add_picture(picture)
    tags.save()


def generate_collection() -> None:
    if not DEFINITION.exists():
        print(f"Error: no collection definition at {DEFINITION}", file=sys.stderr)
        sys.exit(1)

    definition = yaml.safe_load(DEFINITION.read_text())
    audio = definition["audio"]
    if audio["codec"] != "flac":
        print(f"Error: unsupported codec {audio['codec']!r}", file=sys.stderr)
        sys.exit(1)
    template = definition["path_template"]

    # The collection is rebuilt from scratch, so that a track renamed or dropped
    # in the definition doesn't leave a stale file behind to be scanned.
    if COLLECTION_DIR.exists():
        print(f"Removing existing collection at {COLLECTION_DIR}")
        shutil.rmtree(COLLECTION_DIR)

    print(f"Generating collection in {COLLECTION_DIR}")
    tracks_written = 0
    seconds_written = 0
    for album in definition["albums"]:
        print(f"\n{album['album_artist']} — {album['title']} ({album['year']})")
        track_total = len(album["tracks"])
        cover = album.get("cover")
        original = open_original(cover) if cover else None
        image_format = cover_format(cover) if cover else None
        picture = None
        if cover and cover.get("embedded"):
            picture = cover_picture(encode_cover(original, COVER_SIZE, image_format))
        album_dirs = set()
        for track in album["tracks"]:
            path = track_path(template, album, track)
            seconds = parse_duration(track["duration"])
            write_silence(path, seconds, audio)
            write_tags(path, album, track, track_total, picture)
            album_dirs.add(path.parent)
            tracks_written += 1
            seconds_written += seconds
            embedded = "  + cover" if picture else ""
            print(
                f"  ✓ {path.relative_to(COLLECTION_DIR)}  ({track['duration']}){embedded}"
            )
        if cover and "folder" in cover:
            (album_dir,) = album_dirs
            target = write_folder_cover(album_dir, cover, original, image_format)
            print(f"  ✓ {target.relative_to(COLLECTION_DIR)}  (cover)")

    size = sum(f.stat().st_size for f in COLLECTION_DIR.rglob("*.flac"))
    print(
        f"\n✓ Wrote {tracks_written} tracks "
        f"({seconds_written // 60}:{seconds_written % 60:02d} of silence, "
        f"{size / 1024 / 1024:.1f} MiB) to {COLLECTION_DIR}"
    )


if __name__ == "__main__":
    generate_collection()
