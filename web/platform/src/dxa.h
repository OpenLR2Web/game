#pragma once
// Minimal DXA archive reader (DxLib DxArchive format v6/v7) for the web build.
// The format and algorithms are ported from dep/DxLib/DxArchive_.cpp (DxLib 3.25a).

#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

class DxaArchive {
public:
    struct Entry {
        std::string name; // original case name as stored in the archive
        bool isDirectory = false;
        uint64_t dataOffset = 0; // absolute offset of (encrypted, possibly compressed) data in image
        uint64_t dataSize = 0;   // decompressed size
        uint64_t pressDataSize = 0;
        bool compressed = false;
        std::string keyPath; // uppercase key path used for v7 per-file decryption
    };

    // Loads and parses the archive file. Returns nullptr on failure.
    static std::shared_ptr<DxaArchive> Open(const std::string& path);

    bool Find(const std::string& innerPath, Entry& out) const;
    // Reads and decrypts/decompresses a file into out. Returns false if not found or corrupt.
    bool ReadFile(const std::string& innerPath, std::vector<uint8_t>& out) const;
    // Returns entry names of a virtual directory ("" = root).
    std::vector<std::string> List(const std::string& innerDir) const;

    const std::string& path() const { return path_; }

private:
    std::string path_;
    std::vector<uint8_t> image_;
    // key: lowercase relative path with '/' separators (e.g. "font.lr2font" or "sub/file.tga")
    std::unordered_map<std::string, Entry> entries_;
    uint64_t dataStart_ = 0;
    uint64_t version_ = 0;
    uint32_t charCodeFormat_ = 932;
    uint8_t legacyKey_[12]{};
    uint8_t legacyV2_[32]{};

    friend class DxaParser;
};
