// Minimal CP932 <-> UTF-8 iconv implementation for Emscripten.
// Replaces glibc iconv, which is not available in Emscripten's musl libc.
#include "iconv.h"

#include <cerrno>
#include <cstdint>
#include <cstring>

#include "cp932_table.inc"

namespace {

bool is_cp932_name(const char* name)
{
    if (!name) return false;
    // Accept CP932 and common aliases.
    return !strcasecmp(name, "CP932") || !strcasecmp(name, "SHIFT_JIS") || !strcasecmp(name, "SJIS") ||
           !strcasecmp(name, "WINDOWS-31J") || !strcasecmp(name, "MS932");
}

bool is_utf8_name(const char* name)
{
    return name && !strcasecmp(name, "UTF-8");
}

uint16_t cp932_to_uni(uint16_t code)
{
    unsigned lo = 0, hi = kCp932ForwardCount;
    while (lo < hi) {
        unsigned mid = (lo + hi) / 2;
        uint16_t key = kCp932Forward[mid][0];
        if (key == code) return kCp932Forward[mid][1];
        if (key < code) lo = mid + 1;
        else hi = mid;
    }
    return 0;
}

uint16_t uni_to_cp932(uint16_t uni)
{
    unsigned lo = 0, hi = kCp932ReverseCount;
    while (lo < hi) {
        unsigned mid = (lo + hi) / 2;
        uint16_t key = kCp932Reverse[mid][0];
        if (key == uni) return kCp932Reverse[mid][1];
        if (key < uni) lo = mid + 1;
        else hi = mid;
    }
    return 0;
}

size_t encode_utf8(uint32_t cp, char* out)
{
    if (cp < 0x80) {
        out[0] = static_cast<char>(cp);
        return 1;
    }
    if (cp < 0x800) {
        out[0] = static_cast<char>(0xC0 | (cp >> 6));
        out[1] = static_cast<char>(0x80 | (cp & 0x3F));
        return 2;
    }
    out[0] = static_cast<char>(0xE0 | (cp >> 12));
    out[1] = static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
    out[2] = static_cast<char>(0x80 | (cp & 0x3F));
    return 3;
}

// Returns bytes consumed or 0 on invalid/unsupported sequence.
size_t decode_utf8(const unsigned char* in, size_t avail, uint32_t& cp)
{
    if (avail == 0) return 0;
    unsigned char b0 = in[0];
    if (b0 < 0x80) {
        cp = b0;
        return 1;
    }
    if ((b0 & 0xE0) == 0xC0 && avail >= 2 && (in[1] & 0xC0) == 0x80) {
        cp = ((b0 & 0x1F) << 6) | (in[1] & 0x3F);
        if (cp < 0x80) return 0;
        return 2;
    }
    if ((b0 & 0xF0) == 0xE0 && avail >= 3 && (in[1] & 0xC0) == 0x80 && (in[2] & 0xC0) == 0x80) {
        cp = ((b0 & 0x0F) << 12) | ((in[1] & 0x3F) << 6) | (in[2] & 0x3F);
        if (cp < 0x800) return 0;
        return 3;
    }
    if ((b0 & 0xF8) == 0xF0 && avail >= 4 && (in[1] & 0xC0) == 0x80 && (in[2] & 0xC0) == 0x80 &&
        (in[3] & 0xC0) == 0x80) {
        cp = ((b0 & 0x07) << 18) | ((in[1] & 0x3F) << 12) | ((in[2] & 0x3F) << 6) | (in[3] & 0x3F);
        if (cp < 0x10000 || cp > 0x10FFFF) return 0;
        return 4;
    }
    return 0;
}

enum class Direction { Cp932ToUtf8, Utf8ToCp932 };

struct IconvState {
    Direction dir;
};

} // namespace

extern "C" iconv_t iconv_open(const char* tocode, const char* fromcode)
{
    if (is_utf8_name(tocode) && is_cp932_name(fromcode))
        return new IconvState{Direction::Cp932ToUtf8};
    if (is_cp932_name(tocode) && is_utf8_name(fromcode))
        return new IconvState{Direction::Utf8ToCp932};
    errno = EINVAL;
    return reinterpret_cast<iconv_t>(-1);
}

extern "C" size_t iconv(iconv_t cd, char** inbuf, size_t* inbytesleft, char** outbuf, size_t* outbytesleft)
{
    if (cd == reinterpret_cast<iconv_t>(-1) || cd == nullptr) {
        errno = EBADF;
        return static_cast<size_t>(-1);
    }
    if (inbuf == nullptr || *inbuf == nullptr) {
        // Flush request: all output is written immediately, nothing to do.
        return 0;
    }
    IconvState* st = static_cast<IconvState*>(cd);
    const unsigned char* in = reinterpret_cast<const unsigned char*>(*inbuf);
    size_t inLeft = *inbytesleft;
    unsigned char* out = reinterpret_cast<unsigned char*>(*outbuf);
    size_t outLeft = *outbytesleft;
    size_t nonreversible = 0;

    while (inLeft > 0) {
        if (st->dir == Direction::Cp932ToUtf8) {
            uint32_t cp = 0;
            size_t consumed = 0;
            unsigned char b0 = in[0];
            if (b0 < 0x80) {
                cp = b0;
                consumed = 1;
            } else if (b0 >= 0xA1 && b0 <= 0xDF) {
                cp = cp932_to_uni(b0);
                consumed = 1;
            } else if (b0 >= 0x81 && b0 <= 0x9F || b0 >= 0xE0 && b0 <= 0xFC) {
                if (inLeft < 2) {
                    errno = EINVAL;
                    goto fail;
                }
                uint16_t code = static_cast<uint16_t>((b0 << 8) | in[1]);
                cp = cp932_to_uni(code);
                consumed = 2;
            } else {
                cp = 0xFFFD;
                consumed = 1;
            }
            if (cp == 0) cp = 0xFFFD;
            char tmp[4];
            size_t n = encode_utf8(cp, tmp);
            if (n > outLeft) {
                errno = E2BIG;
                goto fail;
            }
            memcpy(out, tmp, n);
            out += n;
            outLeft -= n;
            in += consumed;
            inLeft -= consumed;
        } else {
            uint32_t cp = 0;
            size_t consumed = decode_utf8(in, inLeft, cp);
            if (consumed == 0) {
                // Invalid UTF-8: emit '?' like a lossy encoder.
                cp = '?';
                consumed = 1;
            }
            uint16_t code = 0;
            if (cp < 0x80) code = static_cast<uint16_t>(cp);
            else if (cp <= 0xFFFF) code = uni_to_cp932(static_cast<uint16_t>(cp));
            if (code == 0) {
                code = '?';
                nonreversible = static_cast<size_t>(-1);
            }
            if (code < 0x100) {
                if (outLeft < 1) {
                    errno = E2BIG;
                    goto fail;
                }
                *out++ = static_cast<unsigned char>(code);
                outLeft--;
            } else {
                if (outLeft < 2) {
                    errno = E2BIG;
                    goto fail;
                }
                *out++ = static_cast<unsigned char>(code >> 8);
                *out++ = static_cast<unsigned char>(code & 0xFF);
                outLeft -= 2;
            }
            in += consumed;
            inLeft -= consumed;
        }
    }

    *inbuf = reinterpret_cast<char*>(const_cast<unsigned char*>(in));
    *inbytesleft = inLeft;
    *outbuf = reinterpret_cast<char*>(out);
    *outbytesleft = outLeft;
    return nonreversible;

fail:
    *inbuf = reinterpret_cast<char*>(const_cast<unsigned char*>(in));
    *inbytesleft = inLeft;
    *outbuf = reinterpret_cast<char*>(out);
    *outbytesleft = outLeft;
    return static_cast<size_t>(-1);
}

extern "C" int iconv_close(iconv_t cd)
{
    delete static_cast<IconvState*>(cd);
    return 0;
}
