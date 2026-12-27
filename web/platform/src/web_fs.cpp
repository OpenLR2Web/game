#include "web_fs.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <dirent.h>
#include <sys/stat.h>
#include <unistd.h>
#include <unordered_map>

namespace web {

namespace {

std::unordered_map<std::string, std::shared_ptr<DxaArchive>>& ArchiveCache()
{
    static std::unordered_map<std::string, std::shared_ptr<DxaArchive>> cache;
    return cache;
}

std::vector<std::string> Split(const std::string& path)
{
    std::vector<std::string> comps;
    size_t i = 0;
    while (i < path.size()) {
        size_t j = path.find('/', i);
        if (j == std::string::npos) j = path.size();
        std::string c = path.substr(i, j - i);
        if (!c.empty() && c != ".") {
            if (c == "..") {
                if (!comps.empty() && comps.back() != "..") comps.pop_back();
                else comps.push_back(c);
            } else {
                comps.push_back(c);
            }
        }
        i = j + 1;
    }
    return comps;
}

bool StatPath(const std::string& p, struct stat& st)
{
    return stat(p.c_str(), &st) == 0;
}

// Finds a directory entry in dirPath matching name (exact case preferred, then case-insensitive).
bool FindEntry(const std::string& dirPath, const std::string& name, std::string& outName)
{
    std::string direct = dirPath == "/" ? "/" + name : dirPath + "/" + name;
    struct stat st;
    if (StatPath(direct, st)) {
        outName = name;
        return true;
    }
    DIR* d = opendir(dirPath.c_str());
    if (!d) return false;
    std::string lower = ToLowerAscii(name);
    bool found = false;
    while (struct dirent* e = readdir(d)) {
        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0) continue;
        if (ToLowerAscii(e->d_name) == lower) {
            outName = e->d_name;
            found = true;
            break;
        }
    }
    closedir(d);
    return found;
}

// Walks absolute components case-insensitively. Returns resolved absolute path or empty.
std::string CaseResolveAbsolute(const std::string& absPath)
{
    std::vector<std::string> comps = Split(absPath);
    std::string cur = "/";
    for (const std::string& c : comps) {
        std::string found;
        if (!FindEntry(cur, c, found)) {
            // Wildcard components (e.g. "*.tga") are not resolved here.
            return {};
        }
        cur = cur == "/" ? "/" + found : cur + "/" + found;
    }
    return cur;
}

std::string AbsoluteFromCwd(const std::string& normalized)
{
    if (!normalized.empty() && normalized[0] == '/') return normalized;
    char buf[2048];
    if (!getcwd(buf, sizeof(buf))) return "/" + normalized;
    std::string cwd(buf);
    if (cwd.empty()) cwd = "/";
    if (cwd.back() != '/') cwd += '/';
    return cwd + normalized;
}

std::shared_ptr<DxaArchive> GetArchive(const std::string& fsPath)
{
    auto& cache = ArchiveCache();
    auto it = cache.find(fsPath);
    if (it != cache.end()) return it->second;
    auto arc = DxaArchive::Open(fsPath);
    cache[fsPath] = arc;
    return arc;
}

} // namespace

std::string ToLowerAscii(const std::string& s)
{
    std::string out = s;
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a');
    }
    return out;
}

std::string NormalizePath(const std::string& path)
{
    std::string out;
    out.reserve(path.size());
    for (char c : path) out.push_back(c == '\\' ? '/' : c);
    bool absolute = !out.empty() && out[0] == '/';
    std::vector<std::string> comps;
    size_t i = 0;
    while (i < out.size()) {
        size_t j = out.find('/', i);
        if (j == std::string::npos) j = out.size();
        std::string c = out.substr(i, j - i);
        if (!c.empty() && c != ".") {
            if (c == "..") {
                if (!comps.empty() && comps.back() != "..") comps.pop_back();
                else if (!absolute) comps.push_back(c);
            } else {
                comps.push_back(c);
            }
        }
        i = j + 1;
    }
    std::string res = absolute ? "/" : "";
    for (size_t k = 0; k < comps.size(); k++) {
        if (k) res += '/';
        res += comps[k];
    }
    return res;
}

bool ResolvePath(const std::string& path, ResolvedPath& out)
{
    out = ResolvedPath{};
    if (path.empty()) return false;
    std::string norm = NormalizePath(path);
    std::string abs = AbsoluteFromCwd(norm);
    std::string real = CaseResolveAbsolute(abs);
    if (!real.empty()) {
        out.fsPath = real;
        return true;
    }
    // DXA fallback: try prefixes of the path: <prefix>.dxa contains the remainder.
    std::vector<std::string> comps = Split(abs);
    for (int k = int(comps.size()) - 1; k >= 1; --k) {
        std::string prefix = "/";
        for (int i = 0; i < k; i++) {
            if (i) prefix += '/';
            prefix += comps[i];
        }
        std::string candidate = CaseResolveAbsolute(prefix + ".dxa");
        if (candidate.empty()) continue;
        struct stat st;
        if (!StatPath(candidate, st) || !S_ISREG(st.st_mode)) continue;
        auto arc = GetArchive(candidate);
        if (!arc) continue;
        std::string inner;
        for (int i = k; i < int(comps.size()); i++) {
            if (!inner.empty()) inner += '/';
            inner += comps[i];
        }
        DxaArchive::Entry e;
        if (!arc->Find(inner, e)) continue;
        out.archive = arc;
        out.innerPath = inner;
        out.fsPath = candidate;
        return true;
    }
    return false;
}

bool ReadFile(const std::string& path, std::vector<uint8_t>& out)
{
    ResolvedPath rp;
    if (!ResolvePath(path, rp)) return false;
    if (rp.archive) return rp.archive->ReadFile(rp.innerPath, out);
    FILE* f = fopen(rp.fsPath.c_str(), "rb");
    if (!f) return false;
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    if (size < 0) {
        fclose(f);
        return false;
    }
    fseek(f, 0, SEEK_SET);
    out.resize(size_t(size));
    size_t got = size ? fread(out.data(), 1, size_t(size), f) : 0;
    fclose(f);
    if (got != size_t(size)) return false;
    return true;
}

bool FileExists(const std::string& path)
{
    ResolvedPath rp;
    return ResolvePath(path, rp);
}

FILE* OpenFileCaseInsensitive(const std::string& path, const char* mode)
{
    const std::string normalized = NormalizePath(path);
    const std::string absolute = AbsoluteFromCwd(normalized);
    const std::string resolved = CaseResolveAbsolute(absolute);
    return std::fopen(resolved.empty() ? path.c_str() : resolved.c_str(), mode);
}

long long FileSize(const std::string& path)
{
    ResolvedPath rp;
    if (!ResolvePath(path, rp)) return -1;
    if (rp.archive) {
        DxaArchive::Entry e;
        if (!rp.archive->Find(rp.innerPath, e)) return -1;
        return static_cast<long long>(e.dataSize);
    }
    struct stat st;
    if (!StatPath(rp.fsPath, st)) return -1;
    return static_cast<long long>(st.st_size);
}

bool IsDirectory(const std::string& path)
{
    ResolvedPath rp;
    if (!ResolvePath(path, rp)) return false;
    if (rp.archive) return false;
    struct stat st;
    return StatPath(rp.fsPath, st) && S_ISDIR(st.st_mode);
}

void ClearArchiveCache()
{
    ArchiveCache().clear();
}

} // namespace web

extern "C" FILE* web_fopen(const char* path, const char* mode)
{
    if (!path || !mode) return nullptr;
    return web::OpenFileCaseInsensitive(path, mode);
}
