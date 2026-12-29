#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define PLM_NO_STDIO
#define PL_MPEG_IMPLEMENTATION
#include "pl_mpeg.h"

#define LR2_LEGACY_MAX_BYTES (16u * 1024u * 1024u)
#define LR2_LEGACY_MAX_PIXELS (4u * 1024u * 1024u)

static plm_t *g_decoder;
static plm_frame_t *g_pending;
static uint8_t *g_rgba;
static int g_width;
static int g_height;

static int legacy_mpeg_has_mpeg2_extension(const uint8_t *data, int length)
{
    for (int i = 0; i + 3 < length; i++)
        if (data[i] == 0x00 && data[i + 1] == 0x00 && data[i + 2] == 0x01 && data[i + 3] == 0xb5) return 1;
    return 0;
}

void legacy_mpeg_close(void)
{
    if (g_decoder) plm_destroy(g_decoder);
    free(g_rgba);
    g_decoder = NULL;
    g_pending = NULL;
    g_rgba = NULL;
    g_width = 0;
    g_height = 0;
}

int legacy_mpeg_open(const uint8_t *data, int length)
{
    legacy_mpeg_close();
    if (!data || length < 16 || (uint32_t)length > LR2_LEGACY_MAX_BYTES) return 0;
    /* pl_mpeg implements MPEG-1 only. MPEG-2 sequence extensions use start
       code 0xB5; refuse them instead of rendering a misleading partial decode. */
    if (legacy_mpeg_has_mpeg2_extension(data, length)) return 0;
    uint8_t *copy = (uint8_t *)malloc((size_t)length);
    if (!copy) return 0;
    memcpy(copy, data, (size_t)length);
    g_decoder = plm_create_with_memory(copy, (size_t)length, 1);
    if (!g_decoder) { free(copy); return 0; }
    plm_set_audio_enabled(g_decoder, 0);
    if (!plm_has_headers(g_decoder) || plm_get_num_video_streams(g_decoder) < 1) {
        legacy_mpeg_close();
        return 0;
    }
    g_width = plm_get_width(g_decoder);
    g_height = plm_get_height(g_decoder);
    if (g_width < 1 || g_height < 1 || g_width > 4096 || g_height > 4096 ||
        (uint64_t)g_width * (uint64_t)g_height > LR2_LEGACY_MAX_PIXELS) {
        legacy_mpeg_close();
        return 0;
    }
    g_rgba = (uint8_t *)malloc((size_t)g_width * (size_t)g_height * 4u);
    if (!g_rgba) { legacy_mpeg_close(); return 0; }
    g_pending = plm_decode_video(g_decoder);
    if (!g_pending) { legacy_mpeg_close(); return 0; }
    return 1;
}

int legacy_mpeg_width(void) { return g_width; }
int legacy_mpeg_height(void) { return g_height; }
double legacy_mpeg_duration(void) { return g_decoder ? plm_get_duration(g_decoder) : 0.0; }
double legacy_mpeg_framerate(void) { return g_decoder ? plm_get_framerate(g_decoder) : 0.0; }
double legacy_mpeg_time(void) { return g_decoder ? plm_get_time(g_decoder) : 0.0; }
uint8_t *legacy_mpeg_frame_ptr(void) { return g_rgba; }

static int legacy_mpeg_copy_frame(plm_frame_t *frame)
{
    if (!frame || !g_rgba || g_width < 1) return 0;
    plm_frame_to_rgba(frame, g_rgba, g_width * 4);
    /* pl_mpeg's RGBA converter writes RGB channels only. Initialize alpha so
       uninitialized heap bytes cannot make the native WebGL BGA transparent. */
    const size_t pixel_count = (size_t)g_width * (size_t)g_height;
    for (size_t pixel = 0; pixel < pixel_count; ++pixel) g_rgba[pixel * 4u + 3u] = 255;
    return 1;
}

int legacy_mpeg_next(void)
{
    if (!g_decoder) return 0;
    plm_frame_t *frame = g_pending;
    g_pending = NULL;
    if (!frame) frame = plm_decode_video(g_decoder);
    return legacy_mpeg_copy_frame(frame);
}

int legacy_mpeg_seek(double seconds)
{
    if (!g_decoder) return 0;
    if (seconds < 0.0) seconds = 0.0;
    double duration = plm_get_duration(g_decoder);
    if (duration > 0.0 && seconds > duration) seconds = duration;
    g_pending = NULL;
    return legacy_mpeg_copy_frame(plm_seek_frame(g_decoder, seconds, 1));
}
