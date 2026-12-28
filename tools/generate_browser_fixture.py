#!/usr/bin/env python3
"""Build a deterministic, original LR2 geometry/audio fixture for browser CI."""
import argparse
import io
import wave
import zipfile
from pathlib import Path


def wav_silence(seconds=0.2, rate=22050):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(b"\0\0" * int(seconds * rate))
    return stream.getvalue()


def skin(kind, title):
    # Native parser's #INFORMATION fields: type,title,maker,thumbnail,flags,w,h.
    lines = [
        f"#INFORMATION,{kind},{title},OpenLR2 test fixture,,0,640,480",
        "#RESOLUTION,640,480",
        "#IMAGE,LR2files/Theme/BrowserFixture/geometry.bmp",
        "#SRC_IMAGE,0,0,0,0,2,2,1,1,0,0",
        "#DST_IMAGE,0,0,0,0,640,480,0,255,255,255,255,0,0,0,0,0,0,0,0,0,0",
    ]
    if kind == 5:
        # Give the real song-select scene visible native bar hit targets and
        # titles. The previous flat background alone hid the wheel and made
        # pointer navigation impossible to diagnose or exercise.
        lines.extend(["#FONT,20,0,0", "#BAR_CENTER,15"])
        for bar_type in range(9):
            lines.append(f"#SRC_BAR_BODY,{bar_type},0,0,0,2,2,1,1,0,0")
        lines.append("#SRC_BAR_TITLE,0,0,0,0,0,0,0,0,0,0")
        for index in range(30):
            y = 18 + index * 14
            lines.append(f"#DST_BAR_BODY_OFF,{index},0,32,{y},576,14,0,255,255,255,255,0,0,0")
            lines.append(f"#DST_BAR_BODY_ON,{index},0,32,{y},576,14,0,255,255,255,255,1,0,0")
        lines.append("#DST_BAR_TITLE,0,0,8,0,560,14,0,255,255,255,255,1,0,0")
    return ("\n".join(lines) + "\n").encode("ascii")


def bmp_geometry():
    # 2x2 uncompressed 24-bit BMP: four authored, high-contrast flat-color quadrants.
    # BMP rows are bottom-up and padded to four-byte boundaries.
    import struct
    pixels = bytes((255, 48, 32, 32, 220, 80, 0, 0,  # orange / green
                    32, 80, 240, 240, 220, 32, 0, 0))  # blue / yellow
    offset, size = 54, 54 + len(pixels)
    return (b"BM" + struct.pack("<IHHI", size, 0, 0, offset) +
            struct.pack("<IiiHHIIiiII", 40, 2, 2, 1, 24, 0, len(pixels), 2835, 2835, 0, 0) + pixels)


def make_fixture(destination):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    blank = wav_silence()
    entries = {
        "LR2files/Theme/BrowserFixture/geometry.bmp": bmp_geometry(),
        # The import-ready gate still requires LR2's legacy default path.
        # This is the same authored geometry and uses the native CSV parser.
        "LR2files/Theme/LR2/Select/geometry.bmp": bmp_geometry(),
        "LR2files/Theme/LR2/Select/select.csv": skin(5, "Geometry Select"),
        "LR2files/Theme/BrowserFixture/select.lr2skin": skin(5, "Geometry Select"),
        "LR2files/Theme/BrowserFixture/decide.lr2skin": skin(6, "Geometry Decide"),
        "LR2files/Theme/BrowserFixture/result.lr2skin": skin(7, "Geometry Result"),
        "LR2files/Theme/BrowserFixture/play_5.lr2skin": skin(0, "Geometry 5 Key"),
        "LR2files/Theme/BrowserFixture/play_7.lr2skin": skin(0, "Geometry 7 Key"),
        "LR2files/Config/keyconfig_def.xml": b"<?xml version=\"1.0\"?><KEYCONFIG/>\n",
        # Map the generated P1 note lanes to physical scan code 0x2c (KeyZ).
        # OpenLR2 prefers its own file when present, so provide both configs.
        "LR2files/Config/keyconfig.xml": (
            b"<?xml version=\"1.0\"?><keyconfig>"
            + b"".join(f"<key{lane:02d}><id>44</id></key{lane:02d}>".encode("ascii")
                       for lane in range(1, 8))
            + b"</keyconfig>\n"
        ),
        "LR2files/Config/openlr2-keyconfig.xml": (
            b"<?xml version=\"1.0\"?><keyconfig>"
            + b"".join(f"<key{lane:02d}><id>44</id></key{lane:02d}>".encode("ascii")
                       for lane in range(1, 8))
            + b"</keyconfig>\n"
        ),
        "LR2files/Config/keyconfig_5.xml": (
            b"<?xml version=\"1.0\"?><keyconfig>"
            + b"".join(f"<key{lane:02d}><id>44</id></key{lane:02d}>".encode("ascii")
                       for lane in range(1, 8))
            + b"</keyconfig>\n"
        ),
        "LR2files/Config/openlr2-keyconfig_5.xml": (
            b"<?xml version=\"1.0\"?><keyconfig>"
            + b"".join(f"<key{lane:02d}><id>44</id></key{lane:02d}>".encode("ascii")
                       for lane in range(1, 8))
            + b"</keyconfig>\n"
        ),
        "LR2files/Sound/lr2/decide.wav": blank,
        "LR2files/Bgm/LR2 ver sta/select.wav": blank,
        "LR2files/Bgm/LR2 ver sta/decide.wav": blank,
        "LR2files/Sound/lr2.lr2ss": (
            b"#INFORMATION,10,Geometry sound,,\n"
            b"#SELECT,LR2files/Bgm/LR2 ver sta/select.wav\n"
            b"#DECIDE,LR2files/Bgm/LR2 ver sta/decide.wav\n"
        ),
        "LR2files/Config/browser-fixture.txt": b"Original generated flat geometry and silence only.\n",
    }
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, payload in sorted(entries.items()):
            # The native installer intentionally strips a single archive root.
            # Keep LR2files as the first retained path component.
            info = zipfile.ZipInfo(
                "BrowserFixtureAssets/" + name, date_time=(2020, 1, 1, 0, 0, 0)
            )
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, payload, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    print(make_fixture(parser.parse_args().output))
