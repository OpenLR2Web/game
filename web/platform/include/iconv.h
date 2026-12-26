#pragma once
// Minimal iconv subset for the Emscripten build of OpenLR2.
// OpenLR2 only uses iconv for CP932 <-> UTF-8 conversion in En_fileutil.cpp.
// The real implementation lives in web/platform/src/iconv_cp932.cpp.

#include <cstddef>

#ifdef __cplusplus
extern "C" {
#endif

typedef void* iconv_t;

iconv_t iconv_open(const char* tocode, const char* fromcode);
size_t iconv(iconv_t cd, char** inbuf, size_t* inbytesleft, char** outbuf, size_t* outbytesleft);
int iconv_close(iconv_t cd);

#ifdef __cplusplus
}
#endif
