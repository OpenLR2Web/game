#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int legacy_mpeg_open(const unsigned char *data, int length);
void legacy_mpeg_close(void);
int legacy_mpeg_width(void);
int legacy_mpeg_height(void);
double legacy_mpeg_duration(void);
double legacy_mpeg_framerate(void);
double legacy_mpeg_time(void);
unsigned char *legacy_mpeg_frame_ptr(void);
int legacy_mpeg_next(void);
int legacy_mpeg_seek(double seconds);

int main(int argc, char **argv)
{
    assert(argc == 3);
    if (strcmp(argv[2], "oversize") == 0) {
        size_t n = 16u * 1024u * 1024u + 1u;
        unsigned char *big = (unsigned char *)calloc(n, 1);
        assert(big && legacy_mpeg_open(big, (int)n) == 0);
        free(big); legacy_mpeg_close(); return 0;
    }
    FILE *f = fopen(argv[1], "rb");
    assert(f);
    fseek(f, 0, SEEK_END); long n = ftell(f); rewind(f);
    assert(n > 0 && n <= 16 * 1024 * 1024);
    unsigned char *data = (unsigned char *)malloc((size_t)n);
    assert(data && fread(data, 1, (size_t)n, f) == (size_t)n);
    fclose(f);
    const int opened = legacy_mpeg_open(data, (int)n);
    free(data);
    if (strcmp(argv[2], "reject") == 0) {
        assert(!opened); legacy_mpeg_close(); return 0;
    }
    assert(opened);
    assert(legacy_mpeg_width() == 160 && legacy_mpeg_height() == 120);
    assert(legacy_mpeg_duration() > 1.0 && legacy_mpeg_duration() < 3.0);
    assert(legacy_mpeg_framerate() > 23.0 && legacy_mpeg_framerate() < 25.0);
    int frames = 0;
    double previous = -1.0;
    unsigned long long checksum = 0;
    while (legacy_mpeg_next()) {
        double time = legacy_mpeg_time();
        assert(time + 0.0001 >= previous);
        previous = time;
        const unsigned char *pixels = legacy_mpeg_frame_ptr();
        for (int alpha = 3; alpha < 160 * 120 * 4; alpha += 4) assert(pixels[alpha] == 255);
        for (int i = 0; i < 160 * 120 * 4; i += 97) checksum += pixels[i];
        frames++;
        if (frames >= 100) break;
    }
    assert(frames >= 35 && frames <= 60 && checksum > 1000);
    assert(legacy_mpeg_seek(0.75));
    assert(legacy_mpeg_time() > 0.6 && legacy_mpeg_time() < 0.9);
    legacy_mpeg_close();
    assert(legacy_mpeg_width() == 0 && legacy_mpeg_height() == 0);
    return 0;
}
