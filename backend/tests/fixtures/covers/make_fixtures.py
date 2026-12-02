#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["mutagen>=1.47", "pillow>=11"]
# ///
"""Makes the audio files `backend/src/covers/tests.rs` reads: a moment of silence each, carrying
a picture the way some file in the wild does. Needs `ffmpeg` on the PATH. Run it from anywhere:

    ./backend/tests/fixtures/covers/make_fixtures.py

The pictures are solid squares, so each file stays a few kilobytes. Their sizes say which picture
a test got: the front cover is 320 px, a back cover 640 px, a small one 200 px.
"""

import base64
import io
import struct
import subprocess
from pathlib import Path

from mutagen.aiff import AIFF
from mutagen.apev2 import APEBinaryValue, APEv2
from mutagen.flac import FLAC, Picture
from mutagen.id3 import APIC, ID3, TIT2
from mutagen.mp4 import MP4, MP4Cover
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis
from mutagen.wave import WAVE
from PIL import Image

HERE = Path(__file__).resolve().parent


def jpeg(side: int, color=(200, 40, 40), mode="RGB", progressive=False) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (side, side), color).convert(mode).save(
        out, "JPEG", quality=80, progressive=progressive
    )
    return out.getvalue()


def png(side: int, color=(40, 40, 200)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (side, side), color).save(out, "PNG")
    return out.getvalue()


def png_bomb() -> bytes:
    """A PNG header declaring 50,000 x 50,000 pixels, with an empty IDAT behind it."""
    import zlib

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data))
        )

    ihdr = struct.pack(">IIBBBBB", 50_000, 50_000, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", b"") + chunk(b"IEND", b"")
    )


FRONT = jpeg(320)
BACK = jpeg(640, (40, 160, 40))


def silence(name: str, *codec: str) -> Path:
    path = HERE / name
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
         "-t", "0.05", "-map_metadata", "-1", "-fflags", "+bitexact", *codec, str(path)],
        check=True,
    )
    return path


def flac_picture(data: bytes, mime="image/jpeg", kind=3, side=320) -> Picture:
    picture = Picture()
    picture.type = kind
    picture.mime = mime
    picture.width = picture.height = side
    picture.depth = 24
    picture.data = data
    return picture


def flac(name: str) -> FLAC:
    return FLAC(silence(name, "-c:a", "flac"))


def vorbis_picture_comment(picture: Picture) -> str:
    return base64.b64encode(picture.write()).decode("ascii")


def apic(data: bytes, kind=3, mime="image/jpeg") -> APIC:
    return APIC(encoding=3, mime=mime, type=kind, desc="", data=data)


def main() -> None:
    # FLAC: a native PICTURE block.
    f = flac("picture.flac")
    f.add_picture(flac_picture(FRONT))
    f.save()

    # FLAC with an ID3v2 tag stuck on the front, before `fLaC`.
    f = flac("id3-before-flac.flac")
    f.add_picture(flac_picture(FRONT))
    f.save()
    tag = ID3()
    tag.add(TIT2(encoding=3, text="Stuck on the front"))
    out = io.BytesIO()
    tag.save(out, v2_version=3)
    path = HERE / "id3-before-flac.flac"
    path.write_bytes(out.getvalue() + path.read_bytes())

    # FLAC: the picture as a base64 METADATA_BLOCK_PICTURE Vorbis comment.
    f = flac("vorbis-comment-picture.flac")
    f["METADATA_BLOCK_PICTURE"] = [vorbis_picture_comment(flac_picture(FRONT))]
    f.save()

    # FLAC: the legacy COVERART comment, the picture's bytes in base64.
    f = flac("coverart.flac")
    f["COVERART"] = [base64.b64encode(FRONT).decode("ascii")]
    f["COVERARTMIME"] = ["image/jpeg"]
    f.save()

    # FLAC: a back cover only.
    f = flac("back-only.flac")
    f.add_picture(flac_picture(BACK, kind=4, side=640))
    f.save()

    # FLAC: a back cover, larger, and the front.
    f = flac("back-and-front.flac")
    f.add_picture(flac_picture(BACK, kind=4, side=640))
    f.add_picture(flac_picture(FRONT))
    f.save()

    # FLAC: a decompression bomb, a PNG declaring 50,000 x 50,000.
    f = flac("bomb.flac")
    f.add_picture(flac_picture(png_bomb(), mime="image/png", side=50_000))
    f.save()

    # FLAC: a CMYK progressive JPEG.
    f = flac("cmyk-progressive.flac")
    f.add_picture(flac_picture(jpeg(320, mode="CMYK", progressive=True)))
    f.save()

    # FLAC: a picture whose type is `-->`, its data a URL.
    f = flac("url.flac")
    f.add_picture(flac_picture(b"https://example.com/cover.jpg", mime="-->"))
    f.save()

    # FLAC: a PICTURE block claiming 16 MiB of picture data it doesn't have.
    f = flac("lying-length.flac")
    f.add_picture(flac_picture(FRONT))
    f.save()
    path = HERE / "lying-length.flac"
    raw = bytearray(path.read_bytes())
    at = raw.index(FRONT) - 4  # the picture data's length, just before it
    raw[at : at + 4] = struct.pack(">I", 16 * 1024 * 1024)
    path.write_bytes(bytes(raw))

    # Ogg Vorbis and Opus: METADATA_BLOCK_PICTURE.
    for name, codec, kind in [
        ("picture.ogg", ["-c:a", "libvorbis"], OggVorbis),
        ("picture.opus", ["-c:a", "libopus", "-ar", "48000"], OggOpus),
    ]:
        f = kind(silence(name, *codec))
        f["METADATA_BLOCK_PICTURE"] = [vorbis_picture_comment(flac_picture(FRONT))]
        f.save()

    # MP3: ID3v2 APIC, the front cover.
    path = silence("apic.mp3", "-c:a", "libmp3lame", "-b:a", "8k")
    tag = ID3()
    tag.add(apic(FRONT))
    tag.save(path)

    # MP3: an APE tag's `Cover Art (Front)`: a file name, a null byte, then the picture.
    path = silence("ape.mp3", "-c:a", "libmp3lame", "-b:a", "8k")
    tag = APEv2()
    tag["Cover Art (Front)"] = APEBinaryValue(b"cover.jpg\x00" + FRONT)
    tag.save(path)

    # M4A: the MP4 `covr` atom, a type code rather than a MIME type.
    path = silence("covr.m4a", "-c:a", "aac", "-b:a", "16k")
    f = MP4(path)
    f["covr"] = [MP4Cover(png(320), imageformat=MP4Cover.FORMAT_PNG)]
    f.save()

    # WAV and AIFF: an ID3 chunk.
    for name, kind in [("id3-chunk.wav", WAVE), ("id3-chunk.aiff", AIFF)]:
        f = kind(silence(name))
        f.add_tags()
        f.tags.add(apic(FRONT))
        f.save()

    # A small front cover, for the folder-against-tags tests.
    f = flac("small.flac")
    f.add_picture(flac_picture(png(200), mime="image/png", side=200))
    f.save()

    # No picture at all.
    flac("none.flac")


if __name__ == "__main__":
    main()
