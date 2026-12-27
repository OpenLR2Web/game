#pragma once

#include <algorithm>
#include <cmath>

namespace openlr2_web {

struct MovieState {
    static constexpr int kMaxDimension = 4096;
    static constexpr int kMaxPixels = 16 * 1024 * 1024;

    static bool validDimensions(int width, int height) {
        return width > 0 && height > 0 && width <= kMaxDimension && height <= kMaxDimension &&
               static_cast<long long>(width) * height <= kMaxPixels;
    }
    static bool validPlayMode(int mode) { return mode == 1 || mode == 3; }
    static double boundedRate(double rate) {
        if (!std::isfinite(rate) || rate <= 0.0) return 0.0;
        return std::clamp(rate, 0.25, 4.0);
    }
    static int boundedSeekMillis(int milliseconds) { return std::max(0, milliseconds); }
};

} // namespace openlr2_web
