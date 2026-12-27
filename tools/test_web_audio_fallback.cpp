#include "../web/platform/src/web_audio_fallback.h"

#include <cassert>
#include <cmath>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

int main(int argc, char** argv) {
    assert(argc == 3);
    std::ifstream f(argv[1], std::ios::binary);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(f)), {});
    openlr2_web::DecodedAudioFallback decoded;
    std::string error;
    const std::string expected = argv[2];
    int yields = 0;
    const bool ok = openlr2_web::DecodeAudioFallback(bytes.data(), bytes.size(), decoded, error, [&yields]() { ++yields; });
    if (expected == "reject") {
        assert(!ok);
        assert(!error.empty());
        return 0;
    }
    if (expected == "oversize") {
        assert(!ok);
        assert(error.find("64 MiB") != std::string::npos);
        return 0;
    }
    assert(ok && error.empty());
    assert(decoded.format == expected);
    assert(decoded.sampleRate == 48000);
    assert(decoded.channels == 2);
    assert(decoded.frames > 47000 && decoded.frames < 50000);
    assert(yields >= 1);
    assert(decoded.interleaved.size() == static_cast<size_t>(decoded.frames) * decoded.channels);
    double square = 0.0;
    for (float sample : decoded.interleaved) {
        assert(std::isfinite(sample));
        square += static_cast<double>(sample) * sample;
    }
    const double rms = std::sqrt(square / decoded.interleaved.size());
    assert(rms > 0.03 && rms < 0.3);
}
