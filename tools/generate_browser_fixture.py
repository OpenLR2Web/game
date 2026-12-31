#!/usr/bin/env python3
"""Build a deterministic, original LR2 geometry/audio fixture for browser CI."""
import argparse
import io
import subprocess
import tempfile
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
    # Leave the gameplay BGA viewport clear so the native BGA base/layer/poor
    # pixel regression is visible without an opaque test backdrop covering it.
    background_width, background_height = (320, 120) if kind == 0 else (640, 480)
    lines = [
        f"#INFORMATION,{kind},{title},OpenLR2 test fixture,,0,640,480",
        "#RESOLUTION,640,480",
    ]
    # Keep the gameplay skin free of fixture geometry. The earlier full-screen
    # sprite made native BGA pixel samples ambiguous, even after its nominal
    # destination width was narrowed. Select still uses geometry to expose
    # native wheel hit targets and preview changes.
    if kind != 0:
        lines.extend([
            "#IMAGE,LR2files/Theme/BrowserFixture/geometry.bmp",
            "#SRC_IMAGE,0,0,0,0,2,2,1,1,0,0",
            "#DST_IMAGE,0,0,0,0,640,480,0,255,255,255,255,0,0,0,0,0,0,0,0,0,0",
        ])
    if kind == 5:
        # Give the real song-select scene visible native bar hit targets and
        # titles. The previous flat background alone hid the wheel and made
        # pointer navigation impossible to diagnose or exercise.
        lines.extend(["#FONT,20,0,0", "#BAR_CENTER,15", "#BGASIZE,Normal,Expand"])
        for bar_type in range(9):
            lines.append(f"#SRC_BAR_BODY,{bar_type},0,0,0,2,2,1,1,0,0")
        lines.append("#SRC_BAR_TITLE,0,0,0,0,0,0,0,0,0,0")
        for index in range(30):
            y = 18 + index * 14
            lines.append(f"#DST_BAR_BODY_OFF,{index},0,32,{y},576,14,0,255,255,255,255,0,0,0")
            lines.append(f"#DST_BAR_BODY_ON,{index},0,32,{y},576,14,0,255,255,255,255,1,0,0")
        lines.append("#DST_BAR_TITLE,0,0,8,0,560,14,0,255,255,255,255,1,0,0")
        # Show the native captured preview so CI can sample the thumbnail that
        # MakeSkinPreview replaces as different soundsets are selected.
        lines.extend([
            "#SRC_IMAGE,105,105,0,0,64,64,1,1,0,0",
            "#DST_IMAGE,105,0,320,80,160,120,0,255,255,255,255,0,0,0",
        ])
    if kind == 0:
        # BGA viewport used by the native pixel regression in smoke_web.py.
        # Source geometry is deliberately synthetic; AddDrawingBuffer_BGA
        # uses the chart-selected BGA graph handles for the actual pixels.
        lines.extend([
            "#SRC_BGA,0,0,0,0,2,2,1,1,0,0",
            "#DST_BGA,0,0,320,120,240,240,0,255,255,255,255,0,0,0",
        ])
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


def bmp_bga(background, patch=None):
    # 256x256 deterministic 24-bit BMP. Black in the overlay is the native
    # LR2 transparency key, leaving the blue base visible around its red patch.
    import struct
    width = height = 256
    rows = bytearray()
    for y in range(height - 1, -1, -1):
        for x in range(width):
            rgb = patch[2] if patch and patch[0] <= x < patch[0] + patch[1] and patch[0] <= y < patch[0] + patch[1] else background
            rows.extend((rgb[2], rgb[1], rgb[0]))
        rows.extend(b"\0" * ((4 - (width * 3) % 4) % 4))
    offset = 54
    size = offset + len(rows)
    return (b"BM" + struct.pack("<IHHI", size, 0, 0, offset) +
            struct.pack("<IiiHHIIiiII", 40, width, height, 1, 24, 0, len(rows), 2835, 2835, 0, 0) + rows)


def wmv2_bga():
    # WMV8 is WMV2 inside ASF. Keep an audio stream containing only silence to
    # verify that the video decoder selects the video stream from mixed ASF.
    with tempfile.TemporaryDirectory(prefix="openlr2-wmv2-") as tmp:
        path = Path(tmp) / "bga-base.WMV"
        command = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-fflags", "+bitexact",
            "-f", "lavfi", "-i", "color=c=0x1c48d8:s=640x480:r=12:d=1.5",
            "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
            "-map", "0:v:0", "-map", "1:a:0", "-t", "1.5",
            "-c:v", "wmv2", "-b:v", "360k", "-g", "1", "-threads", "1",
            "-c:a", "wmav2", "-b:a", "32k",
            "-metadata", "creation_time=2000-01-01T00:00:00Z", "-flags:v", "+bitexact",
            "-f", "asf", str(path),
        ]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
        return path.read_bytes()


def asymmetric_video(codec, container):
    """Create a static, silent four-quadrant movie for native orientation tests."""
    extension = {"mpeg1video": ".mpg", "wmv2": ".WMV"}[codec]
    with tempfile.TemporaryDirectory(prefix="openlr2-orientation-") as tmp:
        path = Path(tmp) / ("orientation" + extension)
        filters = (
            "drawbox=x=iw/2:y=0:w=iw/2:h=ih/2:color=green:t=fill,"
            "drawbox=x=0:y=ih/2:w=iw/2:h=ih/2:color=blue:t=fill,"
            "drawbox=x=iw/2:y=ih/2:w=iw/2:h=ih/2:color=yellow:t=fill"
        )
        frame_rate = 25 if codec == "mpeg1video" else 12
        command = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-fflags", "+bitexact",
            # MPEG-1 video does not support 12 fps; 25 fps is a valid MPEG
            # frame rate. The WMV2 encoder accepts the source rate as-is.
            "-f", "lavfi", "-i", f"color=c=red:s=640x480:r={frame_rate}:d=10",
            "-vf", filters, "-an", "-c:v", codec, "-g", "1", "-threads", "1",
            "-pix_fmt", "yuv420p", "-flags:v", "+bitexact", "-f", container, str(path),
        ]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
        return path.read_bytes()


def make_fixture(destination, video_bga=None, synthetic_wmv2=False, orientation_codec=None):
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
        "LR2files/BMS/Smoke/bga-base.bmp": bmp_bga((28, 72, 216)),
        "LR2files/BMS/Smoke/bga-overlay.bmp": bmp_bga((0, 0, 0), (80, 96, (232, 36, 24))),
        "LR2files/BMS/Smoke/bga-poor.bmp": bmp_bga((232, 176, 24)),
        "LR2files/Theme/BrowserFixture/soundset-a.bmp": bmp_bga((24, 210, 54)),
        "LR2files/Theme/BrowserFixture/soundset-b.bmp": bmp_bga((218, 28, 192)),
        "LR2files/Bgm/LR2 ver sta/select.wav": blank,
        "LR2files/Bgm/LR2 ver sta/decide.wav": blank,
        "LR2files/Sound/lr2.lr2ss": (
            b"#INFORMATION,10,Geometry sound,fixture,LR2files/Theme/BrowserFixture/soundset-a.bmp\n"
            b"#SELECT,LR2files/Bgm/LR2 ver sta/select.wav\n"
            b"#DECIDE,LR2files/Bgm/LR2 ver sta/decide.wav\n"
        ),
        "LR2files/Sound/lr2-alt.lr2ss": (
            b"#INFORMATION,10,Geometry sound alternate,fixture,LR2files/Theme/BrowserFixture/soundset-b.bmp\n"
            b"#SELECT,LR2files/Bgm/LR2 ver sta/select.wav\n"
            b"#DECIDE,LR2files/Bgm/LR2 ver sta/decide.wav\n"
        ),
        "LR2files/Config/browser-fixture.txt": b"Original generated flat geometry and silence only.\n",
    }
    if orientation_codec:
        codec, container, filename = {
            "mpeg1": ("mpeg1video", "mpeg", "bga-base.mpg"),
            "wmv2": ("wmv2", "asf", "bga-base.WMV"),
        }[orientation_codec]
        entries["LR2files/BMS/Smoke/" + filename] = asymmetric_video(codec, container)
    elif video_bga:
        entries["LR2files/BMS/Smoke/bga-base.WMV"] = Path(video_bga).read_bytes()
    elif synthetic_wmv2:
        entries["LR2files/BMS/Smoke/bga-base.WMV"] = wmv2_bga()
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
    parser.add_argument("--video-bga", type=Path,
                        help="include a local silent ASF/WMV BGA clip for native codec tests")
    parser.add_argument("--synthetic-wmv2-bga", action="store_true",
                        help="include an original generated silent WMV2 clip for native codec tests")
    parser.add_argument("--orientation-codec", choices=("mpeg1", "wmv2"),
                        help="include an original static asymmetric silent video for orientation checks")
    args = parser.parse_args()
    print(make_fixture(args.output, args.video_bga, args.synthetic_wmv2_bga, args.orientation_codec))
