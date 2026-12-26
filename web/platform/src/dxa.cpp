#include "dxa.h"

#include <algorithm>
#include <cstdio>
#include <cstring>

namespace {

// ---------------------------------------------------------------------------
// SHA-256 (needed for DXA v7 keys)
// ---------------------------------------------------------------------------
struct Sha256 {
    uint32_t state[8];
    uint64_t bitlen;
    uint8_t data[64];
    size_t datalen;
};

constexpr uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

inline uint32_t rotr(uint32_t x, uint32_t n) { return (x >> n) | (x << (32 - n)); }

void sha256_transform(Sha256& ctx, const uint8_t data[64])
{
    uint32_t m[64];
    for (int i = 0; i < 16; i++) {
        m[i] = (uint32_t(data[i * 4]) << 24) | (uint32_t(data[i * 4 + 1]) << 16) |
               (uint32_t(data[i * 4 + 2]) << 8) | uint32_t(data[i * 4 + 3]);
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr(m[i - 15], 7) ^ rotr(m[i - 15], 18) ^ (m[i - 15] >> 3);
        uint32_t s1 = rotr(m[i - 2], 17) ^ rotr(m[i - 2], 19) ^ (m[i - 2] >> 10);
        m[i] = m[i - 16] + s0 + m[i - 7] + s1;
    }
    uint32_t a = ctx.state[0], b = ctx.state[1], c = ctx.state[2], d = ctx.state[3];
    uint32_t e = ctx.state[4], f = ctx.state[5], g = ctx.state[6], h = ctx.state[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        uint32_t ch = (e & f) ^ (~e & g);
        uint32_t temp1 = h + S1 + ch + K[i] + m[i];
        uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t temp2 = S0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }
    ctx.state[0] += a;
    ctx.state[1] += b;
    ctx.state[2] += c;
    ctx.state[3] += d;
    ctx.state[4] += e;
    ctx.state[5] += f;
    ctx.state[6] += g;
    ctx.state[7] += h;
}

void sha256_init(Sha256& ctx)
{
    ctx.datalen = 0;
    ctx.bitlen = 0;
    ctx.state[0] = 0x6a09e667;
    ctx.state[1] = 0xbb67ae85;
    ctx.state[2] = 0x3c6ef372;
    ctx.state[3] = 0xa54ff53a;
    ctx.state[4] = 0x510e527f;
    ctx.state[5] = 0x9b05688c;
    ctx.state[6] = 0x1f83d9ab;
    ctx.state[7] = 0x5be0cd19;
}

void sha256_update(Sha256& ctx, const uint8_t* data, size_t len)
{
    for (size_t i = 0; i < len; i++) {
        ctx.data[ctx.datalen++] = data[i];
        if (ctx.datalen == 64) {
            sha256_transform(ctx, ctx.data);
            ctx.bitlen += 512;
            ctx.datalen = 0;
        }
    }
}

void sha256_final(Sha256& ctx, uint8_t hash[32])
{
    size_t i = ctx.datalen;
    if (ctx.datalen < 56) {
        ctx.data[i++] = 0x80;
        while (i < 56) ctx.data[i++] = 0;
    } else {
        ctx.data[i++] = 0x80;
        while (i < 64) ctx.data[i++] = 0;
        sha256_transform(ctx, ctx.data);
        memset(ctx.data, 0, 56);
    }
    ctx.bitlen += uint64_t(ctx.datalen) * 8;
    for (int j = 0; j < 8; j++) ctx.data[63 - j] = uint8_t((ctx.bitlen >> (j * 8)) & 0xff);
    sha256_transform(ctx, ctx.data);
    for (int j = 0; j < 8; j++) {
        hash[j * 4 + 0] = uint8_t((ctx.state[j] >> 24) & 0xff);
        hash[j * 4 + 1] = uint8_t((ctx.state[j] >> 16) & 0xff);
        hash[j * 4 + 2] = uint8_t((ctx.state[j] >> 8) & 0xff);
        hash[j * 4 + 3] = uint8_t(ctx.state[j] & 0xff);
    }
}

void sha256(const uint8_t* data, size_t len, uint8_t out[32])
{
    Sha256 ctx;
    sha256_init(ctx);
    sha256_update(ctx, data, len);
    sha256_final(ctx, out);
}

// ---------------------------------------------------------------------------
// DXA crypto
// ---------------------------------------------------------------------------
constexpr size_t kKeyStrLen = 12;
constexpr size_t kKeyV2Len = 32;

void dxa_key_create(uint8_t key[kKeyStrLen])
{
    // Equivalent to DXA_KeyCreate(NULL, key) from DxArchive_.cpp.
    memset(key, 0xAA, kKeyStrLen);
    key[0] = uint8_t(~key[0]);
    key[1] = uint8_t((key[1] >> 4) | (key[1] << 4));
    key[2] = uint8_t(key[2] ^ 0x8a);
    key[3] = uint8_t(~((key[3] >> 4) | (key[3] << 4)));
    key[4] = uint8_t(~key[4]);
    key[5] = uint8_t(key[5] ^ 0xac);
    key[6] = uint8_t(~key[6]);
    key[7] = uint8_t(~((key[7] >> 3) | (key[7] << 5)));
    key[8] = uint8_t((key[8] >> 5) | (key[8] << 3));
    key[9] = uint8_t(key[9] ^ 0x7f);
    key[10] = uint8_t(((key[10] >> 4) | (key[10] << 4)) ^ 0xd6);
    key[11] = uint8_t(key[11] ^ 0xcc);
}

void dxa_key_conv(uint8_t* data, size_t size, uint64_t position, const uint8_t* key, size_t keyLen)
{
    size_t pos = size_t(position % keyLen);
    for (size_t i = 0; i < size; i++) {
        data[i] ^= key[pos];
        if (++pos == keyLen) pos = 0;
    }
}

uint32_t rd32(const uint8_t* p)
{
    uint32_t v;
    memcpy(&v, p, 4);
    return v;
}
uint64_t rd64(const uint8_t* p)
{
    uint64_t v;
    memcpy(&v, p, 8);
    return v;
}

bool dxa_decode(const uint8_t* src, size_t srcAvail, uint8_t* dest, uint32_t destSize)
{
    if (srcAvail < 9) return false;
    uint32_t storedDest = rd32(src);
    uint32_t storedSrc = rd32(src + 4);
    if (storedSrc < 9) return false;
    uint32_t srcsize = storedSrc - 9;
    if (storedDest != destSize) return false;
    if (size_t(srcsize) + 9 > srcAvail) return false;
    uint32_t keycode = src[8];
    const uint8_t* sp = src + 9;
    const uint8_t* spEnd = src + 9 + srcsize;
    uint8_t* dp = dest;
    uint8_t* dpEnd = dest + destSize;
    size_t index = 0;
    while (sp < spEnd) {
        if (sp[0] != keycode) {
            if (dp >= dpEnd) return false;
            *dp++ = *sp++;
            continue;
        }
        if (sp + 1 >= spEnd) return false;
        if (sp[1] == keycode) {
            if (dp >= dpEnd) return false;
            *dp++ = uint8_t(keycode);
            sp += 2;
            continue;
        }
        uint32_t code = sp[1];
        if (code > keycode) code--;
        sp += 2;
        uint32_t conbo = code >> 3;
        if (code & (1u << 2)) {
            if (sp >= spEnd) return false;
            conbo |= uint32_t(*sp) << 5;
            sp++;
        }
        conbo += 4;
        uint32_t indexsize = code & 0x3;
        switch (indexsize) {
        case 0:
            if (sp >= spEnd) return false;
            index = *sp++;
            break;
        case 1:
            if (sp + 2 > spEnd) return false;
            index = uint32_t(sp[0]) | (uint32_t(sp[1]) << 8);
            sp += 2;
            break;
        case 2:
            if (sp + 3 > spEnd) return false;
            index = uint32_t(sp[0]) | (uint32_t(sp[1]) << 8) | (uint32_t(sp[2]) << 16);
            sp += 3;
            break;
        case 3:
            if (sp + 4 > spEnd) return false;
            index = rd32(sp);
            sp += 4;
            break;
        }
        index++;
        if (index == 0 || size_t(dp - dest) < index) return false;
        if (dp + conbo > dpEnd) return false;
        if (index < conbo) {
            uint32_t num = uint32_t(index);
            uint32_t remain = conbo;
            while (remain > num) {
                memcpy(dp, dp - num, num);
                dp += num;
                remain -= num;
                num += num;
            }
            if (remain != 0) {
                memcpy(dp, dp - num, remain);
                dp += remain;
            }
        } else {
            memcpy(dp, dp - index, conbo);
            dp += conbo;
        }
    }
    return dp == dpEnd;
}

std::string toLower(std::string s)
{
    for (char& c : s) {
        if (c >= 'A' && c <= 'Z') c = char(c - 'A' + 'a');
        if (c == '\\') c = '/';
    }
    return s;
}

std::string upperAscii(const char* s)
{
    std::string out;
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        unsigned char c = *p;
        if (c >= 'a' && c <= 'z') c = c - 'a' + 'A';
        out.push_back(char(c));
    }
    return out;
}

} // namespace

class DxaParser {
public:
    explicit DxaParser(DxaArchive& a) : a_(a) {}

    bool Parse()
    {
        auto& img = a_.image_;
        if (img.size() < 24) return false;
        uint8_t key[kKeyStrLen];
        dxa_key_create(key);
        uint8_t keyV2[kKeyV2Len];
        static const uint8_t defaultKeyString[5] = {0x44, 0x58, 0x41, 0x52, 0x43}; // "DXARC"
        sha256(defaultKeyString, sizeof(defaultKeyString), keyV2);
        memcpy(a_.legacyKey_, key, kKeyStrLen);
        memcpy(a_.legacyV2_, keyV2, kKeyV2Len);

        uint8_t first[4];
        memcpy(first, img.data(), 4);
        dxa_key_conv(first, 4, 0, keyV2, kKeyV2Len);
        bool v7 = (first[0] == 'D' && first[1] == 'X');
        if (!v7) {
            memcpy(first, img.data(), 4);
            dxa_key_conv(first, 4, 0, key, kKeyStrLen);
            if (!(first[0] == 'D' && first[1] == 'X')) return false;
        }
        uint16_t version;
        memcpy(&version, first + 2, 2);
        if (version < 2 || version > 7) return false;
        a_.version_ = version;

        if (version >= 6) return ParseV6(v7, key, keyV2);
        return ParseV5(version, key);
    }

private:
    bool ParseV5(uint16_t version, const uint8_t* key)
    {
        auto& img = a_.image_;
        if (version < 5) {
            // Older archives are encrypted as a whole with the legacy key.
            dxa_key_conv(img.data(), img.size(), 0, key, kKeyStrLen);
        } else {
            dxa_key_conv(img.data(), 28, 0, key, kKeyStrLen);
        }
        if (memcmp(img.data(), "DX", 2) != 0) return false;
        uint32_t headSize = rd32(img.data() + 4);
        uint32_t dataStart = rd32(img.data() + 8);
        uint32_t nameTableStart = rd32(img.data() + 12);
        uint32_t fileTableStart = rd32(img.data() + 16);
        uint32_t dirTableStart = rd32(img.data() + 20);
        uint32_t charCode = 932;
        if (version >= 4) charCode = rd32(img.data() + 24);
        a_.dataStart_ = dataStart;
        a_.charCodeFormat_ = charCode;
        if (headSize == 0 || uint64_t(nameTableStart) + headSize > img.size()) return false;
        table_.assign(img.begin() + nameTableStart, img.begin() + nameTableStart + headSize);
        if (version >= 5) dxa_key_conv(table_.data(), table_.size(), 0, key, kKeyStrLen);
        fileTableOffset_ = fileTableStart;
        dirTableOffset_ = dirTableStart;
        v5_ = true;
        fileHeadSize_ = (version >= 2) ? 44 : 40;
        return WalkDirectoryV5(0, "", dataStart, key);
    }

    bool ReadName(uint64_t tableOff, uint64_t nameAddr, std::string& upper, std::string& original) const
    {
        (void)tableOff;
        if (nameAddr + 4 > table_.size()) return false;
        const uint8_t* p = table_.data() + nameAddr;
        uint16_t packNum = uint16_t(p[0] | (p[1] << 8));
        size_t upperBytes = size_t(packNum) * 4;
        if (nameAddr + 4 + upperBytes > table_.size()) return false;
        const char* up = reinterpret_cast<const char*>(p + 4);
        upper.assign(up, strnlen(up, upperBytes));
        if (nameAddr + 4 + upperBytes * 2 > table_.size()) {
            original = upper;
            return true;
        }
        const char* orig = reinterpret_cast<const char*>(p + 4 + upperBytes);
        size_t remaining = table_.size() - (nameAddr + 4 + upperBytes);
        original.assign(orig, strnlen(orig, remaining));
        return true;
    }

    bool ParseV6(bool v7, const uint8_t* key, const uint8_t* keyV2)
    {
        auto& img = a_.image_;
        uint8_t hdr[48];
        memcpy(hdr, img.data(), sizeof(hdr));
        if (v7)
            dxa_key_conv(hdr, sizeof(hdr), 0, keyV2, kKeyV2Len);
        else
            dxa_key_conv(hdr, sizeof(hdr), 0, key, kKeyStrLen);
        if (!(hdr[0] == 'D' && hdr[1] == 'X')) return false;
        uint32_t headSize = rd32(hdr + 4);
        uint64_t dataStart = rd64(hdr + 8);
        uint64_t nameTableStart = rd64(hdr + 16);
        uint64_t fileTableStart = rd64(hdr + 24);
        uint64_t dirTableStart = rd64(hdr + 32);
        uint64_t charCode = rd64(hdr + 40);
        a_.dataStart_ = dataStart;
        a_.charCodeFormat_ = uint32_t(charCode);
        if (headSize == 0 || nameTableStart + headSize > img.size()) return false;
        table_.assign(img.begin() + nameTableStart, img.begin() + nameTableStart + headSize);
        if (v7)
            dxa_key_conv(table_.data(), table_.size(), 0, keyV2, kKeyV2Len);
        else
            dxa_key_conv(table_.data(), table_.size(), 0, key, kKeyStrLen);
        fileTableOffset_ = fileTableStart;
        dirTableOffset_ = dirTableStart;
        v5_ = false;
        fileHeadSize_ = 64;
        return WalkDirectoryV6(0, "", "", dataStart);
    }

    bool WalkDirectoryV5(uint64_t dirOffset, const std::string& relPrefix, uint64_t dataStart, const uint8_t* key)
    {
        if (walkDepth_ > 32) return false;
        uint64_t abs = dirTableOffset_ + dirOffset;
        if (abs + 16 > table_.size()) return false;
        const uint8_t* d = table_.data() + abs;
        uint32_t fileHeadNum = rd32(d + 8);
        uint32_t fileHeadAddr = rd32(d + 12);
        if (fileHeadNum > 100000) return false;
        walkDepth_++;
        for (uint32_t i = 0; i < fileHeadNum; i++) {
            uint64_t fhAbs = fileTableOffset_ + fileHeadAddr + uint64_t(i) * fileHeadSize_;
            if (fhAbs + fileHeadSize_ > table_.size()) {
                walkDepth_--;
                return false;
            }
            const uint8_t* fh = table_.data() + fhAbs;
            uint32_t nameAddr = rd32(fh + 0);
            uint32_t attrs = rd32(fh + 4);
            uint32_t dataAddr = rd32(fh + 32);
            uint32_t dataSize = rd32(fh + 36);
            uint32_t pressSize = fileHeadSize_ >= 44 ? rd32(fh + 40) : 0xffffffffu;
            std::string upper, original;
            if (!ReadName(0, nameAddr, upper, original)) {
                walkDepth_--;
                return false;
            }
            if (attrs & 0x10) {
                std::string childRel = relPrefix.empty() ? original : relPrefix + "/" + original;
                if (!WalkDirectoryV5(dataAddr, childRel, dataStart, key)) {
                    walkDepth_--;
                    return false;
                }
            } else {
                DxaArchive::Entry e;
                e.name = original;
                e.dataOffset = dataStart + dataAddr;
                e.dataSize = dataSize;
                e.pressDataSize = pressSize;
                e.compressed = (pressSize != 0xffffffffu);
                e.keyPath = "";
                std::string rel = relPrefix.empty() ? original : relPrefix + "/" + original;
                a_.entries_[toLower(rel)] = e;
            }
        }
        walkDepth_--;
        return true;
    }

    bool WalkDirectoryV6(uint64_t dirOffset, const std::string& relPrefix, const std::string& keyPrefix,
                         uint64_t dataStart)
    {
        if (walkDepth_ > 32) return false;
        uint64_t abs = dirTableOffset_ + dirOffset;
        if (abs + 32 > table_.size()) return false;
        const uint8_t* d = table_.data() + abs;
        uint64_t fileHeadNum = rd64(d + 16);
        uint64_t fileHeadAddr = rd64(d + 24);
        if (fileHeadNum > 100000) return false;
        walkDepth_++;
        for (uint64_t i = 0; i < fileHeadNum; i++) {
            uint64_t fhAbs = fileTableOffset_ + fileHeadAddr + i * 64;
            if (fhAbs + 64 > table_.size()) {
                walkDepth_--;
                return false;
            }
            const uint8_t* fh = table_.data() + fhAbs;
            uint64_t nameAddr = rd64(fh + 0);
            uint64_t attrs = rd64(fh + 8);
            uint64_t dataAddr = rd64(fh + 32);
            uint64_t dataSize = rd64(fh + 40);
            uint64_t pressSize = rd64(fh + 48);
            std::string upper, original;
            if (!ReadName(0, nameAddr, upper, original)) {
                walkDepth_--;
                return false;
            }
            if (attrs & 0x10) {
                std::string childRel = relPrefix.empty() ? original : relPrefix + "/" + original;
                std::string childKey = keyPrefix + upper;
                WalkDirectoryV6(dataAddr, childRel, childKey, dataStart);
            } else {
                DxaArchive::Entry e;
                e.name = original;
                e.dataOffset = dataStart + dataAddr;
                e.dataSize = dataSize;
                e.pressDataSize = pressSize;
                e.compressed = (pressSize != 0xffffffffffffffffULL);
                e.keyPath = keyPrefix + upper;
                std::string rel = relPrefix.empty() ? original : relPrefix + "/" + original;
                a_.entries_[toLower(rel)] = e;
            }
        }
        walkDepth_--;
        return true;
    }

    DxaArchive& a_;
    std::vector<uint8_t> table_;
    uint64_t fileTableOffset_ = 0;
    uint64_t dirTableOffset_ = 0;
    uint32_t fileHeadSize_ = 64;
    bool v5_ = false;
    int walkDepth_ = 0;
};

std::shared_ptr<DxaArchive> DxaArchive::Open(const std::string& path)
{
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return nullptr;
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    if (size <= 24) {
        fclose(f);
        return nullptr;
    }
    fseek(f, 0, SEEK_SET);
    auto archive = std::make_shared<DxaArchive>();
    archive->path_ = path;
    archive->image_.resize(size_t(size));
    size_t got = fread(archive->image_.data(), 1, size_t(size), f);
    fclose(f);
    if (got != size_t(size)) return nullptr;
    DxaParser parser(*archive);
    if (!parser.Parse()) return nullptr;
    return archive;
}

bool DxaArchive::Find(const std::string& innerPath, Entry& out) const
{
    auto it = entries_.find(toLower(innerPath));
    if (it == entries_.end()) return false;
    out = it->second;
    return true;
}

bool DxaArchive::ReadFile(const std::string& innerPath, std::vector<uint8_t>& out) const
{
    Entry e;
    if (!Find(innerPath, e)) return false;
    if (e.compressed) {
        if (e.dataOffset >= image_.size() || e.pressDataSize > image_.size() - e.dataOffset) return false;
        std::vector<uint8_t> buf(image_.begin() + e.dataOffset, image_.begin() + e.dataOffset + e.pressDataSize);
        if (version_ >= 7) {
            uint8_t fileKey[kKeyV2Len];
            sha256(reinterpret_cast<const uint8_t*>(e.keyPath.data()), e.keyPath.size(), fileKey);
            dxa_key_conv(buf.data(), buf.size(), e.dataSize, fileKey, kKeyV2Len);
        } else if (version_ >= 5) {
            dxa_key_conv(buf.data(), buf.size(), e.dataSize, legacyKey_, kKeyStrLen);
        }
        if (e.dataSize > (1ull << 30)) return false;
        out.assign(size_t(e.dataSize), 0);
        if (!dxa_decode(buf.data(), buf.size(), out.data(), uint32_t(e.dataSize))) return false;
        return true;
    }
    if (e.dataOffset >= image_.size() || e.dataSize > image_.size() - e.dataOffset) return false;
    out.assign(image_.begin() + e.dataOffset, image_.begin() + e.dataOffset + e.dataSize);
    uint8_t* data = out.data();
    if (version_ >= 7) {
        uint8_t fileKey[kKeyV2Len];
        sha256(reinterpret_cast<const uint8_t*>(e.keyPath.data()), e.keyPath.size(), fileKey);
        dxa_key_conv(data, out.size(), e.dataSize, fileKey, kKeyV2Len);
    } else if (version_ >= 5) {
        dxa_key_conv(data, out.size(), e.dataSize, legacyKey_, kKeyStrLen);
    }
    return true;
}

std::vector<std::string> DxaArchive::List(const std::string& innerDir) const
{
    std::string prefix = toLower(innerDir);
    if (!prefix.empty() && prefix.back() != '/') prefix += '/';
    std::vector<std::string> names;
    for (const auto& [key, e] : entries_) {
        if (!key.starts_with(prefix)) continue;
        std::string rest = key.substr(prefix.size());
        auto slash = rest.find('/');
        std::string name = slash == std::string::npos ? e.name : rest.substr(0, slash);
        if (std::find(names.begin(), names.end(), name) == names.end()) names.push_back(name);
    }
    return names;
}
