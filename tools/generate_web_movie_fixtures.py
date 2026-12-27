#!/usr/bin/env python3
"""Generate short silent local BGA fixtures; never adds outputs to the repo."""
from pathlib import Path
import subprocess
import sys


def run(args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path('/tmp/openlr2-web-movie-fixtures')
    out.mkdir(parents=True, exist_ok=True)
    common = ['-f', 'lavfi', '-i', "color=c=0x204060:s=64x64:r=12:d=1", '-vf',
              "drawbox=x='mod(t*40,48)':y=16:w=16:h=32:color=0xff3020:t=fill,drawbox=x=8:y=8:w=48:h=3:color=0xffffff:t=fill",
              '-an', '-t', '1', '-pix_fmt', 'yuv420p']
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *common, '-c:v', 'libx264', '-movflags', '+faststart', str(out / 'bga-geometric-h264.mp4')])
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *common, '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', str(out / 'bga-geometric-vp8.webm')])
    (out / 'bga-silent.bms').write_text(
        '#PLAYER 1\n#TITLE Local synthetic BGA timing fixture\n#BPM 120\n'
        '#PLAYLEVEL 1\n#GENRE synthetic\n#ARTIST local-test\n#BANNER \n#STAGEFILE \n'
        '#BMP01 bga-geometric-h264.mp4\n'
        '#00004:01\n#00104:01\n#00204:01\n#00304:01\n#00404:01\n#00504:01\n#00604:01\n#00704:01\n',
        encoding='ascii')
    for filename in ('bga-geometric-h264.mp4', 'bga-geometric-vp8.webm'):
        probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height,duration',
                                '-show_entries', 'format=format_name,duration', '-of', 'compact=p=0:nk=0', str(out / filename)],
                               check=True, text=True, capture_output=True).stdout.strip()
        print(filename + ': ' + probe)
    print('bga-silent.bms: generated (no note/audio channels)')
    print('fixtures: ' + str(out))


if __name__ == '__main__':
    main()
