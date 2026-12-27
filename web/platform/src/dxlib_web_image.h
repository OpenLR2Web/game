#pragma once

#include <algorithm>
#include <cstdlib>

struct WebImageTransKey {
    int red = 0;
    int green = 0;
    int blue = 0;
    bool enabled = false;
};

inline WebImageTransKey CaptureWebImageTransKey(int red, int green, int blue, bool enabled)
{
    return {std::clamp(red, 0, 255), std::clamp(green, 0, 255), std::clamp(blue, 0, 255), enabled};
}

inline bool WebImagePixelMatchesTransKey(const WebImageTransKey& key, int red, int green, int blue)
{
    if (!key.enabled) return false;
    return std::max({std::abs(red - key.red), std::abs(green - key.green), std::abs(blue - key.blue)}) < 6;
}
