#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace openlr2_web {

struct DecodedAudioFallback {
    std::vector<float> interleaved;
    uint32_t frames = 0;
    uint32_t channels = 0;
    uint32_t sampleRate = 0;
    std::string format;
};

// Local bounded fallback for native FLAC and WAV PCM/float/MS-ADPCM/IMA-ADPCM.
// Returns false for malformed, unsupported, or over-budget streams.
bool DecodeAudioFallback(const uint8_t* data, size_t size, DecodedAudioFallback& out, std::string& error,
                         const std::function<void()>& yieldBetweenChunks = {});

} // namespace openlr2_web
