# v1.0.47 FLAC and ADPCM fallback candidate

The candidate starts from the reviewed v1.0.46 media tree and adds a bounded
local decoder fallback for FLAC and WAV PCM, float, Microsoft ADPCM, and IMA
ADPCM. Browser `decodeAudioData` remains the first choice. Only if it rejects
the local file does the existing FMOD adapter invoke the native decoder.

The fallback supports at most 64 MiB encoded input, mono or stereo, 8–96 kHz,
and 8,388,608 decoded frames. It reads decoded frames in 32,768-frame chunks
and yields through Emscripten Asyncify between chunks. The Web Audio bridge
copies interleaved samples into channel planes in the same bounded chunk size,
yielding between chunks as well. This reduces uninterrupted decode/copy work;
it does not guarantee zero main-thread stalls because decoder setup, input
parsing, allocation, and individual chunks still run on the main thread.

Implementation uses upstream `mackron/dr_libs`, pinned to
`dfbebc36e7a17a0f9511798c1bd77d96f0e74413`. Both headers include MIT-0 terms;
the full selected license is included in the deploy inventory. No decoder
binaries or test media are distributed.

Validation uses generated sine tones for native FLAC, Ogg FLAC, WAV PCM, WAV Microsoft ADPCM,
and WAV IMA ADPCM, plus malformed input rejection, sample/rate/channel checks,
and a mocked production `audio.js` bridge check. These are synthetic local
fixtures. Actual browser playback and performance remain unverified because
the normal Chromium runner is blocked by the host sandbox helper configuration.

The remaining compatibility matrix is intentionally conservative: MP3, AAC,
Vorbis, and Opus depend on browser `decodeAudioData`. Legacy MPEG/AVI and other video decoding
remain browser-native capability-gated only. No external or protected media
was fetched.
