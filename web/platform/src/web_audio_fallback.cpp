#define DR_FLAC_IMPLEMENTATION
#include "dr_flac.h"
#define DR_WAV_IMPLEMENTATION
#include "dr_wav.h"

#include "web_audio_fallback.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

namespace openlr2_web {
namespace {
constexpr size_t kMaxEncodedBytes = 64u * 1024u * 1024u;
constexpr uint64_t kMaxPcmFrames = 8u * 1024u * 1024u;
constexpr uint64_t kDecodeChunkFrames = 32768;
constexpr uint32_t kMinSampleRate = 8000;
constexpr uint32_t kMaxSampleRate = 96000;

bool ValidatePcm(uint64_t frames, uint32_t channels, uint32_t rate, std::string& error)
{
    if (frames == 0 || frames > kMaxPcmFrames) { error = "decoded frame count outside 1..8388608 limit"; return false; }
    if (channels < 1 || channels > 2) { error = "only mono/stereo fallback audio is supported"; return false; }
    if (rate < kMinSampleRate || rate > kMaxSampleRate) { error = "sample rate outside 8000..96000 Hz limit"; return false; }
    if (frames > std::numeric_limits<size_t>::max() / channels) { error = "decoded sample count overflow"; return false; }
    return true;
}

template <typename ReadFrames, typename Close>
bool ReadChunks(uint64_t frames, uint32_t channels, std::vector<float>& output, ReadFrames&& readFrames,
                Close&& close, const std::function<void()>& yieldBetweenChunks, std::string& error)
{
    output.resize(static_cast<size_t>(frames) * channels);
    uint64_t done = 0;
    while (done < frames) {
        const uint64_t count = std::min(kDecodeChunkFrames, frames - done);
        const uint64_t read = readFrames(count, output.data() + static_cast<size_t>(done) * channels);
        if (read != count) { close(); output.clear(); error = "truncated compressed audio frames"; return false; }
        done += read;
        if (done < frames && yieldBetweenChunks) yieldBetweenChunks();
    }
    close();
    return true;
}

template <typename ReadFrames, typename Close>
bool ReadUnknownChunks(uint32_t channels, std::vector<float>& output, ReadFrames&& readFrames,
                       Close&& close, const std::function<void()>& yieldBetweenChunks, std::string& error)
{
    std::vector<float> chunk(static_cast<size_t>(kDecodeChunkFrames) * channels);
    uint64_t total = 0;
    for (;;) {
        const uint64_t read = readFrames(kDecodeChunkFrames, chunk.data());
        if (read == 0) break;
        if (read > kMaxPcmFrames - total) {
            close(); output.clear(); error = "decoded frame count exceeds 8388608 limit"; return false;
        }
        output.insert(output.end(), chunk.begin(), chunk.begin() + static_cast<size_t>(read) * channels);
        total += read;
        if (read < kDecodeChunkFrames) break;
        if (yieldBetweenChunks) yieldBetweenChunks();
    }
    close();
    if (total == 0) { error = "FLAC stream contains no decodable frames"; return false; }
    return true;
}

bool DecodeFlac(const uint8_t* data, size_t size, DecodedAudioFallback& out, std::string& error,
                const std::function<void()>& yieldBetweenChunks)
{
    drflac* flac = drflac_open_memory(data, size, nullptr);
    if (!flac) { error = "invalid or unsupported FLAC stream"; return false; }
    const uint64_t frames = flac->totalPCMFrameCount;
    const uint32_t channels = flac->channels;
    const uint32_t rate = flac->sampleRate;
    if (frames != 0) {
        if (!ValidatePcm(frames, channels, rate, error)) { drflac_close(flac); return false; }
        if (!ReadChunks(frames, channels, out.interleaved,
                        [flac](uint64_t n, float* dst) { return drflac_read_pcm_frames_f32(flac, n, dst); },
                        [flac]() { drflac_close(flac); }, yieldBetweenChunks, error)) { out = {}; return false; }
    } else {
        if (!ValidatePcm(1, channels, rate, error)) { drflac_close(flac); return false; }
        if (!ReadUnknownChunks(channels, out.interleaved,
                               [flac](uint64_t n, float* dst) { return drflac_read_pcm_frames_f32(flac, n, dst); },
                               [flac]() { drflac_close(flac); }, yieldBetweenChunks, error)) { out = {}; return false; }
    }
    out.frames = static_cast<uint32_t>(out.interleaved.size() / channels); out.channels = channels; out.sampleRate = rate; out.format = "FLAC";
    return true;
}

bool DecodeWave(const uint8_t* data, size_t size, DecodedAudioFallback& out, std::string& error,
                const std::function<void()>& yieldBetweenChunks)
{
    drwav wav{};
    if (!drwav_init_memory(&wav, data, size, nullptr)) { error = "invalid or unsupported WAV stream"; return false; }
    const uint64_t frames = wav.totalPCMFrameCount;
    const uint32_t channels = wav.channels;
    const uint32_t rate = wav.sampleRate;
    const uint16_t tag = wav.translatedFormatTag;
    if (tag != DR_WAVE_FORMAT_PCM && tag != DR_WAVE_FORMAT_IEEE_FLOAT &&
        tag != DR_WAVE_FORMAT_ADPCM && tag != DR_WAVE_FORMAT_DVI_ADPCM) {
        drwav_uninit(&wav); error = "WAV format is not PCM, float, Microsoft ADPCM, or IMA ADPCM"; return false;
    }
    if (!ValidatePcm(frames, channels, rate, error)) { drwav_uninit(&wav); return false; }
    if (!ReadChunks(frames, channels, out.interleaved,
                    [&wav](uint64_t n, float* dst) { return drwav_read_pcm_frames_f32(&wav, n, dst); },
                    [&wav]() { drwav_uninit(&wav); }, yieldBetweenChunks, error)) { out = {}; return false; }
    out.frames = static_cast<uint32_t>(frames); out.channels = channels; out.sampleRate = rate;
    switch (tag) {
    case DR_WAVE_FORMAT_PCM: out.format = "WAV/PCM"; break;
    case DR_WAVE_FORMAT_IEEE_FLOAT: out.format = "WAV/float"; break;
    case DR_WAVE_FORMAT_ADPCM: out.format = "WAV/MS-ADPCM"; break;
    case DR_WAVE_FORMAT_DVI_ADPCM: out.format = "WAV/IMA-ADPCM"; break;
    default: break;
    }
    return true;
}
} // namespace

bool DecodeAudioFallback(const uint8_t* data, size_t size, DecodedAudioFallback& out, std::string& error,
                         const std::function<void()>& yieldBetweenChunks)
{
    out = {}; error.clear();
    if (!data || size < 12) { error = "audio data is empty or too short"; return false; }
    if (size > kMaxEncodedBytes) { error = "encoded audio exceeds 64 MiB limit"; return false; }
    if (size >= 4 && (std::memcmp(data, "fLaC", 4) == 0 || std::memcmp(data, "OggS", 4) == 0))
        return DecodeFlac(data, size, out, error, yieldBetweenChunks);
    if (size >= 12 && std::memcmp(data, "RIFF", 4) == 0 && std::memcmp(data + 8, "WAVE", 4) == 0)
        return DecodeWave(data, size, out, error, yieldBetweenChunks);
    error = "fallback supports native FLAC and RIFF/WAVE only";
    return false;
}

} // namespace openlr2_web
