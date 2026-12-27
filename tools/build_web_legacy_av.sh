#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EMSDK_ENV="${1:-${EMSDK_ENV:-}}"
BUILD_ROOT="${2:-${TMPDIR:-/tmp}/openlr2-ffmpeg-7.1.3}"
if [[ -z "$EMSDK_ENV" || ! -f "$EMSDK_ENV" ]]; then
  echo "usage: $0 /path/to/emsdk_env.sh [build-directory]" >&2
  exit 2
fi

VERSION=7.1.3
URL="https://ffmpeg.org/releases/ffmpeg-${VERSION}.tar.xz"
SHA256=f0bf043299db9e3caacb435a712fc541fbb07df613c4b893e8b77e67baf3adbe
ARCHIVE="$BUILD_ROOT/ffmpeg-${VERSION}.tar.xz"
SOURCE="$BUILD_ROOT/source"
BUILD="$BUILD_ROOT/build"

mkdir -p "$BUILD_ROOT"
if [[ ! -f "$ARCHIVE" ]]; then
  if [[ -f "$ROOT/ffmpeg-${VERSION}.tar.xz" ]]; then
    cp "$ROOT/ffmpeg-${VERSION}.tar.xz" "$ARCHIVE"
  else
    curl -fL --retry 2 "$URL" -o "$ARCHIVE"
  fi
fi
echo "$SHA256  $ARCHIVE" | sha256sum -c -
if [[ ! -f "$SOURCE/configure" ]]; then
  rm -rf "$SOURCE"
  mkdir -p "$SOURCE"
  tar -xJf "$ARCHIVE" --strip-components=1 -C "$SOURCE"
fi
mkdir -p "$BUILD"
source "$EMSDK_ENV" >/dev/null 2>&1
EMCC_VERSION="$(emcc --version | head -n 1)"
if [[ "$EMCC_VERSION" != *"Emscripten gcc/clang-like replacement + linker"*"7.0.5"* ]]; then
  echo "Expected pinned Emscripten 7.0.5; got: $EMCC_VERSION" >&2
  exit 2
fi
EMSDK_ROOT="$(cd "$(dirname "$EMSDK_ENV")" && pwd)"

cd "$BUILD"
CONFIG_ARGS=(
  "--prefix=$BUILD_ROOT/install" --target-os=none --arch=wasm32 --cpu=generic
  --enable-cross-compile --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib
  "--nm=$EMSDK_ROOT/upstream/bin/llvm-nm" --strip=llvm-strip
  --disable-autodetect --disable-programs --disable-doc --disable-debug --disable-network --disable-everything --enable-small
  --disable-gpl --disable-version3 --disable-nonfree --disable-encoders --disable-muxers
  --disable-filters --disable-devices --disable-avdevice --disable-avfilter --disable-postproc
  --enable-avcodec --enable-avformat --enable-avutil --enable-swscale --enable-protocol=file
  --enable-demuxer=mpegps,mpegts,avi,asf,mov,matroska,webm,ogg,wav,mp3,flac,gif,image2
  --enable-decoder=mpeg1video,mpeg2video,wmv1,wmv2,wmv3,vc1,mjpeg,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,cinepak,h264,hevc,vp8,vp9,av1,mp3,mp3float,aac,vorbis,opus,flac,pcm_s16le,pcm_s24le,pcm_u8,gif
  --enable-parser=mpegvideo,mpeg4video,vc1,mjpeg,aac,mpegaudio,vorbis,opus,flac,h264,hevc,vp9,av1
  --disable-asm --disable-pthreads --disable-w32threads --disable-os2threads --disable-runtime-cpudetect
  "--extra-cflags=-Oz -fno-exceptions -fno-rtti"
)
"$SOURCE/configure" "${CONFIG_ARGS[@]}"
make -j2

emcc -Oz -I"$BUILD" -I"$SOURCE" -I"$SOURCE/libavcodec" -I"$SOURCE/libavformat" \
  -I"$SOURCE/libavutil" -I"$SOURCE/libswscale" "$ROOT/web/platform/src/legacy_av_decoder.c" \
  "$ROOT/web/platform/src/legacy_audio_decoder.c" \
  "$BUILD/libavformat/libavformat.a" "$BUILD/libavcodec/libavcodec.a" \
  "$BUILD/libswscale/libswscale.a" "$BUILD/libswresample/libswresample.a" "$BUILD/libavutil/libavutil.a" \
  -lm -O2 -sMODULARIZE=1 -sEXPORT_NAME=createLegacyAv -sENVIRONMENT=web,worker,node -sFILESYSTEM=0 \
  -sINCOMING_MODULE_JS_API='["wasmBinary","locateFile"]' -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=134217728 \
  -sEXPORTED_FUNCTIONS='["_malloc","_free","_legacy_av_open","_legacy_av_close","_legacy_av_next","_legacy_av_seek","_legacy_av_width","_legacy_av_height","_legacy_av_duration","_legacy_av_framerate","_legacy_av_time","_legacy_av_frame_ptr","_legacy_av_error","_legacy_audio_open","_legacy_audio_close","_legacy_audio_decode","_legacy_audio_pcm","_legacy_audio_frames","_legacy_audio_channels","_legacy_audio_sample_rate","_legacy_audio_error"]' \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPF32"]' -o "$ROOT/web/site/js/legacy_av_decoder.js"
chmod 644 "$ROOT/web/site/js/legacy_av_decoder.js" "$ROOT/web/site/js/legacy_av_decoder.wasm"
