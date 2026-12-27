#include "../web/platform/src/dxlib_web_image.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <vector>

#define STB_IMAGE_IMPLEMENTATION
#define STB_IMAGE_WRITE_IMPLEMENTATION
#include "../web/platform/third_party/stb_image.h"
#include "../web/platform/third_party/stb_image_write.h"

static std::vector<uint8_t> MakeBmp24()
{
    // 2x2, bottom-up 24-bit BMP: top is green/red, bottom blue/white.
    std::vector<uint8_t> b(70, 0);
    auto u16 = [&](size_t p, uint16_t v) { b[p] = uint8_t(v); b[p + 1] = uint8_t(v >> 8); };
    auto u32 = [&](size_t p, uint32_t v) { for (int i = 0; i < 4; ++i) b[p + i] = uint8_t(v >> (8 * i)); };
    b[0] = 'B'; b[1] = 'M'; u32(2, uint32_t(b.size())); u32(10, 54); u32(14, 40);
    u32(18, 2); u32(22, 2); u16(26, 1); u16(28, 24); u32(34, 16);
    const uint8_t rows[] = { 255,0,0, 255,255,255, 0,0, 0,255,0, 0,0,255, 0,0 };
    for (size_t i = 0; i < sizeof(rows); ++i) b[54 + i] = rows[i];
    return b;
}

static void Append(void* context, void* data, int size)
{
    auto& out = *static_cast<std::vector<uint8_t>*>(context);
    auto* bytes = static_cast<uint8_t*>(data);
    out.insert(out.end(), bytes, bytes + size);
}

int main()
{
    const WebImageTransKey still = CaptureWebImageTransKey(0, 0, 0, true);
    const WebImageTransKey movie = CaptureWebImageTransKey(0, 255, 0, true);
    const WebImageTransKey disabled = CaptureWebImageTransKey(300, -1, 7, false);
    assert(still.red == 0 && still.green == 0 && still.blue == 0 && still.enabled);
    assert(movie.red == 0 && movie.green == 255 && movie.enabled);
    assert(!disabled.enabled && disabled.green == 0);
    assert(WebImagePixelMatchesTransKey(still, 0, 0, 0));
    assert(!WebImagePixelMatchesTransKey(still, 0, 255, 0));
    assert(WebImagePixelMatchesTransKey(movie, 0, 255, 0));
    assert(!WebImagePixelMatchesTransKey(movie, 0, 0, 0));

    int w = 0, h = 0, comp = 0;
    const auto bmp = MakeBmp24();
    uint8_t* pixels = stbi_load_from_memory(bmp.data(), int(bmp.size()), &w, &h, &comp, 4);
    assert(pixels && w == 2 && h == 2 && comp == 3);
    assert(pixels[0] == 0 && pixels[1] == 255 && pixels[2] == 0 && pixels[3] == 255);
    assert(pixels[4] == 255 && pixels[5] == 0 && pixels[6] == 0 && pixels[7] == 255);
    assert(pixels[8] == 0 && pixels[9] == 0 && pixels[10] == 255 && pixels[11] == 255);
    stbi_image_free(pixels);

    const uint8_t rgba[] = { 0,255,0,255, 10,20,30,64, 0,0,0,0, 240,120,30,255 };
    std::vector<uint8_t> png;
    assert(stbi_write_png_to_func(Append, &png, 2, 2, 4, rgba, 8));
    pixels = stbi_load_from_memory(png.data(), int(png.size()), &w, &h, &comp, 4);
    assert(pixels && w == 2 && h == 2 && comp == 4);
    assert(pixels[0] == 0 && pixels[1] == 255 && pixels[2] == 0 && pixels[3] == 255);
    assert(pixels[7] == 64 && pixels[11] == 0);
    stbi_image_free(pixels);
    puts("Web image BGA key and BMP/PNG decode tests passed");
}
