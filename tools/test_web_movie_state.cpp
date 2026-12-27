#include "../web/platform/src/web_movie_state.h"

#include <cassert>
#include <cmath>

int main() {
    using openlr2_web::MovieState;
    assert(MovieState::validDimensions(1920, 1080));
    assert(!MovieState::validDimensions(0, 1080));
    assert(!MovieState::validDimensions(4097, 1));
    assert(MovieState::validDimensions(4096, 4096)); // exactly at the 16 Mpixel cap
    assert(MovieState::validPlayMode(1) && MovieState::validPlayMode(3));
    assert(!MovieState::validPlayMode(0) && !MovieState::validPlayMode(2));
    assert(MovieState::boundedRate(0.01) == 0.25);
    assert(MovieState::boundedRate(2.0) == 2.0);
    assert(MovieState::boundedRate(10.0) == 4.0);
    assert(MovieState::boundedRate(NAN) == 0.0);
    assert(MovieState::boundedSeekMillis(-10) == 0);
    assert(MovieState::boundedSeekMillis(9000) == 9000);
}
