#pragma once
// Browser platform file utilities: case-insensitive path resolution and
// transparent reading from DXA archives (<prefix>.dxa) next to the real file.

#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>

#include "dxa.h"

namespace web {

struct ResolvedPath {
    std::string fsPath;                          // real path in the Emscripten FS (when archive == nullptr)
    std::shared_ptr<DxaArchive> archive;         // non-null when resolved inside a DXA
    std::string innerPath;                       // path inside the archive
};

std::string NormalizePath(const std::string& path);
std::string ToLowerAscii(const std::string& s);

// Resolves a path, trying exact case, case-insensitive components, then DXA archives.
bool ResolvePath(const std::string& path, ResolvedPath& out);

bool ReadFile(const std::string& path, std::vector<uint8_t>& out);
bool FileExists(const std::string& path);
// fopen equivalent that resolves path components case-insensitively, matching
// the Windows filesystem semantics expected by native LR2 skin resources.
FILE* OpenFileCaseInsensitive(const std::string& path, const char* mode);
long long FileSize(const std::string& path);
bool IsDirectory(const std::string& path);

// Drops cached DXA archives whose underlying file changed (call after installing assets).
void ClearArchiveCache();

} // namespace web
