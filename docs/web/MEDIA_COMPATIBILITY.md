# Browser media compatibility: v1.0.50 candidate

This is a candidate implementation matrix. `canPlayType()` is only a hint; the movie bridge now retries local bytes in a worker after a native decode error. Browser-specific native decode still varies. No rendered browser/WebGL smoke was performed. Claims below come from the generated-media FFmpeg WASM harness and deterministic worker/audio bridge tests, not a native browser scene.

## Audio

| Format | Candidate path | Verified status |
| --- | --- | --- |
| PCM | Web Audio `decodeAudioData`, then WAV PCM fallback | generated PCM WAV test passes |
| ADPCM | Web Audio, then WAV Microsoft/IMA ADPCM fallback | generated WAV tests pass |
| FLAC | Web Audio, then local FLAC fallback | generated FLAC/Ogg FLAC tests pass |
| Vorbis | Web Audio, then local FFmpeg audio worker | generated Ogg/Vorbis tone decodes in the exact WASM module; production audio.js worker fallback passes a mocked rejection test |
| MP3 | Web Audio, then local FFmpeg audio worker | generated MP3 tone decodes in the exact WASM module |
| AAC | Web Audio, then local FFmpeg audio worker | generated AAC/M4A tone decodes in the exact WASM module |
| Opus | Web Audio, then local FFmpeg audio worker | generated Ogg/Opus tone decodes; production worker transfer tested |

The audio.js bridge now tries the browser decoder first, then a separate local FFmpeg worker for compressed formats. The worker returns bounded interleaved float PCM to the existing Web Audio bridge. The generated decoder/module and worker tests cover MP3, AAC, Vorbis, and Opus. The existing dr_libs path still handles FLAC and WAV PCM/MS-ADPCM/IMA ADPCM, pinned to `dfbebc36e7a17a0f9511798c1bd77d96f0e74413` under MIT-0. The FFmpeg output caps encoded input at 64 MiB and decoded PCM at 24 MiB; at most two FFmpeg audio fallback workers run at once.

## Video codecs

| Codec | Candidate path | Verified status |
| --- | --- | --- |
| MPEG-1 | native browser, FFmpeg worker attempt, then pl_mpeg MPEG-1 PS worker | prior generated MPEG-1 PS test passes in the pl_mpeg decoder harness; integrated browser worker not rendered |
| MPEG-2 | FFmpeg local worker | AVI fixture decodes; MPEG-2 Program Stream fixture remains rejected during stream analysis. The source forces the MPEG demuxer for pack headers, but this did not resolve the generated PS fixture. |
| WMV7 | FFmpeg local worker | generated WMV1 in ASF decodes |
| WMV8 | FFmpeg local worker | generated WMV2 in ASF decodes |
| WMV9 | FFmpeg local worker | WMV3 decoder is compiled, but no synthetic decoder fixture was available |
| VC-1 | FFmpeg local worker | decoder compiled, no synthetic fixture available |
| MJPEG | FFmpeg local worker | generated AVI/MJPEG fixture decodes |
| DivX / Xvid | FFmpeg local worker | generated MPEG-4 Part 2 XVID-tag and MSMPEG4v3 DIV3-tag AVI fixtures decode |
| Cinepak | FFmpeg local worker | generated Cinepak AVI fixture decodes |
| H.264 | FFmpeg local worker | generated MP4/H.264 fixture decodes |
| H.265 / HEVC | FFmpeg local worker | generated MP4/HEVC fixture decodes |
| VP8 | FFmpeg local worker | generated WebM/VP8 fixture decodes |
| VP9 | FFmpeg local worker | generated Matroska/VP9 fixture decodes |
| AV1 | FFmpeg local worker | generated WebM/AV1 fixture opens but frame decode fails in this Emscripten build; unsupported pending a compatible decoder build |

All positive decode claims above came from generated silent fixtures calling the exact WebAssembly decoder module. Three concurrent movie worker instances decoded separate fixtures and passed latest-generation seek/cancellation checks; the audio worker transfer and production audio.js fallback were tested in Node VM harnesses. This is not a rendered browser result. The worker yields after at most six decoded frames per task; the main thread owns scene timing and WebGL upload. It allows at most three local fallback workers, 64 MiB encoded input per file, 128 MiB aggregate encoded bytes, and 4 Mi-pixels per decoded image (32 Mi-pixels aggregate).

The FFmpeg source bundle is hosted in the candidate under `vendor/ffmpeg-source-bundle-v1.0.50.tar.gz`, beside the runtime. It contains the exact upstream 7.1.3 source archive, SHA, LGPL text, wrapper C sources, workers and pinned build script. The FFmpeg source is pinned to official release 7.1.3 (`f0bf043299db9e3caacb435a712fc541fbb07df613c4b893e8b77e67baf3adbe`), configured with `--disable-gpl --disable-version3 --disable-nonfree`, network/protocol decoding disabled except local file I/O, and decoders/demuxers selected in `tools/build_web_legacy_av.sh`. Configure reports LGPL 2.1 or later. The release includes FFmpeg's LGPL notice and pinned source provenance. The MPEG-1-only pl_mpeg decoder and notice remain for the prior PS fallback.

## Containers and animated images

| Container/format | Candidate path | Verified status |
| --- | --- | --- |
| MPEG Program Stream | FFmpeg worker, then MPEG-1-only pl_mpeg worker | MPEG-1 fixture passes in the existing pl_mpeg harness; MPEG-2 PS fixture fails in FFmpeg WASM and needs a fix |
| AVI | FFmpeg local worker | MJPEG, MPEG-2, MPEG-4 Part 2, MSMPEG4v3, and Cinepak fixtures decode |
| ASF | FFmpeg local worker | WMV1 and WMV2 fixtures decode |
| MP4 | FFmpeg local worker | H.264 and HEVC fixtures decode |
| WebM | FFmpeg local worker | VP8 fixture decodes; AV1 frame decode fails |
| Matroska / MKV | FFmpeg local worker | VP9 fixture decodes |
| MOV | FFmpeg local worker | generated MPEG-4 Part 2/MOV fixture decodes |
| Ogg / WAV | browser Web Audio or FFmpeg worker; dr_libs fallback for WAV/FLAC | generated Ogg/Vorbis and Ogg/Opus tones decode in FFmpeg WASM; WAV PCM/ADPCM and Ogg FLAC pass existing tests |
| Animated GIF | FFmpeg decoder experiment | generated GIF yields one frame, then fails; animated playback is not supported by this candidate |
| BMP, PNG, JPEG | existing native image path | unchanged; no new fixture pass claimed |

## Limits and remaining work

No user resources or media were packaged. Test videos and audio were generated locally and removed after tests. No external protected media was fetched.

The main unresolved target from this pass is MPEG-2 Program Stream demuxing. The AV1 decoder also fails its generated fixture, WMV9/VC-1 lack synthetic fixtures, audio MP3/AAC/Vorbis/Opus are wired through the app bridge but need actual browser playback verification; animated GIF is not handled as a timed sequence. The compressed audio worker bridge and native WebGL scenes still have not been exercised in a browser. Actual browser worker startup, offline service-worker cache retrieval, WebGL compositing, and native macOS rendering remain unverified.
