// Entry point for the browser build of OpenLR2.
//
// This file prepares the persistent virtual filesystem (bootstrap config +
// score database on first launch) and then calls the unmodified upstream
// OpenLR2 main() (compiled as openlr2_upstream_main).

#include "structure.h"
#include "LR2_statlong.h"
#include "LR2_configsave.h"
#include "En_fileutil.h"
#include "iconv.h"

#include <sqlite3.h>
#include <emscripten.h>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <string_view>
#include <sys/stat.h>
#include <unistd.h>

extern int openlr2_upstream_main(int argc, char** argv);

// Preview work uses this serial to notice user input while an Asyncify yield
// temporarily returns control to the browser event loop.
EM_JS(unsigned int, web_preview_input_serial, (), {
    const h = globalThis.__lr2Host;
    return h ? (h.previewCancelSerial >>> 0) : 0;
});

EM_JS(void, web_preview_config_diagnostic, (int enabled), {
    if (new URLSearchParams(globalThis.location.search).get('debugpreview') !== '1') return;
    const state = enabled ? 'on' : 'off';
    const reason = enabled
        ? 'config select.preview=1; automatic song-select previews are enabled'
        : 'config select.preview=0; automatic song-select previews are skipped';
    console.info('[openlr2-preview] effective=' + state + '; reason=' + reason);
});

// Launcher settings are edited as UTF-8 in the browser, while native LR2
// config files are CP932. Keep this conversion at the platform boundary so
// user-entered Japanese paths round-trip through the original config reader.
extern "C" EMSCRIPTEN_KEEPALIVE int web_write_config_utf8(const char* path, const char* contents)
{
    if (path == nullptr || contents == nullptr) return 0;
    const std::string cp932 = utf2ansi(std::string_view(contents), 932);
    const std::string fullPath = std::string("/persist/") + path;
    FILE* file = std::fopen(fullPath.c_str(), "wb");
    if (file == nullptr) return 0;
    const size_t written = std::fwrite(cp932.data(), 1, cp932.size(), file);
    const int closeResult = std::fclose(file);
    return written == cp932.size() && closeResult == 0 ? 1 : 0;
}

namespace {

bool Exists(const char* path)
{
    struct stat st;
    return stat(path, &st) == 0;
}

void WriteText(const char* path, const char* text)
{
    FILE* f = fopen(path, "wb");
    if (!f) {
        fprintf(stderr, "[openlr2-web] cannot write %s\n", path);
        return;
    }
    fwrite(text, 1, strlen(text), f);
    fclose(f);
}

void BootstrapConfig()
{
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::create_directories("LR2files/Config", ec);
    fs::create_directories("LR2files/Database/Score", ec);
    fs::create_directories("LR2files/BMS", ec);
    fs::create_directories("LR2files/Replay", ec);
    fs::create_directories("LR2files/Ghost", ec);
    fs::create_directories("LR2files/SkinCustomize", ec);
    fs::create_directories("LR2files/CustomFolder/TABLES", ec);
    fs::create_directories("screenshot", ec);

    const char* cfgPath = "LR2files/Config/config.xml";
    const char* olrPath = "LR2files/Config/openlr2-config.xml";
    bool needCfg = !Exists(cfgPath);
    bool needOlr = !Exists(olrPath);
    if (!needCfg && !needOlr) return;

    // Fresh browser profiles start with song preview disabled. Existing user
    // configs (including an explicit preview=1) are never rewritten here.
    if (needCfg) WriteText(cfgPath, "<?xml version=\"1.0\" encoding=\"shift_jis\"?>\n<config>\n\t<select>\n\t\t<preview>0</preview>\n\t</select>\n</config>\n");
    if (needOlr) WriteText(olrPath, "<?xml version=\"1.0\" encoding=\"shift_jis\"?>\n<config>\n</config>\n");

    std::unique_ptr<game> g(new game());
    bool cfgOk = ReadConfig(g.get(), cfgPath) != 0;
    bool olrOk = ReadOpenLr2Config(g.get(), olrPath) != 0;
    if (!cfgOk || !olrOk) {
        fprintf(stderr, "[openlr2-web] bootstrap config read failed (config=%d openlr2=%d)\n", cfgOk ? 1 : 0,
                olrOk ? 1 : 0);
        return;
    }
    if (needCfg) {
        // Web-friendly defaults: windowed mode at 640x480, FMOD (Web Audio) enabled,
        // built-in LR2 IR disabled, jukebox scans LR2files/BMS/.
        g->config.system.oldConfigScreenMode = 1;
        g->config.system.screenmode = 1;
        g->config.system.resolution = 0;
        g->config.system.windowsize_x = 640;
        g->config.system.windowsize_y = 480;
        // Full library check on startup and before opening a folder, so assets,
        // BMS songs and generated table folders added after the first launch are
        // picked up without a manual database reset.
        g->config.jukebox.autoreload = 2;
        g->config.jukebox.numOfPath = 2;
        g->config.jukebox.path[0].assign("LR2files/BMS/");
        g->config.jukebox.path[1].assign("LR2files/CustomFolder/TABLES/");
        g->config.jukebox.newsongfolder.assign("NEW SONG/");
        g->config.player.id.assign("player");
        g->config.player.pass.assign("");
        g->config.player.name.assign("player");
        g->config.network.lr2ir = 0;
        g->config.network.lr1ir = 0;
        g->config.network.getRival = false;
        g->config.network.isAutoUpdate = false;
        // ReadConfig above parsed the just-created <preview>0</preview>.
        // Keep that false value; the old launcher bootstrap forced previews
        // back on here before serializing the first config.
        WriteConfigXml(g.get(), cfgPath);
    }
    if (needOlr) {
        g->config.system.screenmode = 1;
        g->config.system.resolution = 0;
        WriteOpenLr2ConfigXml(g.get(), olrPath);
    }
}

bool EnsureScoreDatabase(const char* playerId, const char* passwordHash)
{
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::create_directories("LR2files/Database/Score", ec);
    if (ec || !*playerId || strpbrk(playerId, "/\\*?")) return false;
    const auto path = std::string("LR2files/Database/Score/") + playerId + ".db";
    // Never initialize over an existing file, including an empty or corrupt DB.
    const bool existing = fs::exists(path, ec);
    if (ec) return false;
    sqlite3* db = nullptr;
    const int flags = existing ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE;
    if (sqlite3_open_v2(path.c_str(), &db, flags, nullptr) != SQLITE_OK) {
        if (db) sqlite3_close(db);
        return false;
    }
    if (existing) {
        sqlite3_stmt* row = nullptr;
        bool valid = sqlite3_prepare_v2(db,
            "SELECT scorehash FROM player WHERE id=? AND systemversion=1",
            -1, &row, nullptr) == SQLITE_OK &&
            sqlite3_bind_text(row, 1, playerId, -1, SQLITE_STATIC) == SQLITE_OK &&
            sqlite3_step(row) == SQLITE_ROW;
        sqlite3_finalize(row);
        sqlite3_close(db);
        return valid;
    }
    const char* schema =
        "BEGIN;"
        "CREATE TABLE IF NOT EXISTS player(id TEXT primary key,hash TEXT,name TEXT,irid TEXT,irhash TEXT,"
        "playcount INTEGER,clear INTEGER,fail INTEGER,perfect INTEGER,great INTEGER,good INTEGER,bad INTEGER,"
        "poor INTEGER,playtime INTEGER,combo INTEGER,maxcombo INTEGER,grade_7 INTEGER,grade_5 INTEGER,"
        "grade_14 INTEGER,grade_10 INTEGER,grade_9 INTEGER,trial INTEGER,option INTEGER,systemversion INTEGER,"
        "gradeversion INTEGER, trialversion INTEGER,scorehash TEXT);"
        "CREATE TABLE IF NOT EXISTS score(hash TEXT primary key,clear INTEGER,perfect INTEGER,great INTEGER,"
        "good INTEGER,bad INTEGER,poor INTEGER,totalnotes INTEGER,maxcombo INTEGER,minbp INTEGER,"
        "playcount INTEGER,clearcount INTEGER,failcount INTEGER,rank INTEGER,rate INTEGER,clear_db INTEGER,"
        "op_history INTEGER,scorehash TEXT,ghost TEXT,clear_sd INTEGER,clear_ex INTEGER,op_best INTEGER, "
        "rseed INTEGER, complete INTEGER);"
        "CREATE TABLE IF NOT EXISTS imported_score(hash TEXT PRIMARY KEY, clear INTEGER, perfect INTEGER, "
        "great INTEGER, good INTEGER, bad INTEGER, poor INTEGER, totalnotes INTEGER, maxcombo INTEGER, "
        "minbp INTEGER, playcount INTEGER, clearcount INTEGER, failcount INTEGER, rank INTEGER, rate INTEGER, "
        "clear_db INTEGER, op_history INTEGER, scorehash TEXT, ghost TEXT, clear_sd INTEGER, clear_ex INTEGER, "
        "op_best INTEGER, rseed INTEGER, complete INTEGER);";
    PLAYERSTATISTIC stats{};
    stats.passMD5.assign(passwordHash);
    stats.systemversion = stats.trial = 1;
    auto hash = MakePlayerStatHash(&stats);
    char* insert = sqlite3_mprintf(
             "INSERT OR IGNORE INTO player(id,hash,name,irid,irhash,playcount,clear,fail,perfect,great,good,bad,"
             "poor,playtime,combo,maxcombo,grade_7,grade_5,grade_14,grade_10,grade_9,trial,option,systemversion,"
             "gradeversion,trialversion,scorehash) VALUES('%q','%q','%q','0','',"
             "0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,1,0,0,'%q'); CREATE INDEX hashidx ON score(hash); COMMIT;",
             playerId, passwordHash, playerId, hash.body);
    const bool ok = insert && sqlite3_exec(db, schema, nullptr, nullptr, nullptr) == SQLITE_OK &&
        sqlite3_exec(db, insert, nullptr, nullptr, nullptr) == SQLITE_OK;
    sqlite3_free(insert);
    if (!ok) fprintf(stderr, "[openlr2-web] SQLite: %s\n", sqlite3_errmsg(db));
    sqlite3_close(db);
    if (!ok) std::remove(path.c_str());
    return ok;
}

} // namespace

// Convert UTF-8 text to CP932 for files written in LR2's legacy encoding
// (e.g. generated .lr2folder custom folder definitions). Returns bytes written.
extern "C" EMSCRIPTEN_KEEPALIVE int web_utf8_to_cp932(const char* in, char* out, int outSize)
{
    if (!in || !out || outSize <= 0) return 0;
    iconv_t cd = iconv_open("CP932", "UTF-8");
    if (cd == reinterpret_cast<iconv_t>(-1)) return -1;
    char* pin = const_cast<char*>(in);
    size_t inLeft = strlen(in);
    char* pout = out;
    size_t outLeft = static_cast<size_t>(outSize) - 1;
    iconv(cd, &pin, &inLeft, &pout, &outLeft);
    iconv_close(cd);
    size_t written = static_cast<size_t>(pout - out);
    out[written] = '\0';
    return inLeft > 0 ? -1 : static_cast<int>(written);
}

int main()
{
    if (chdir("/persist") != 0) {
        fprintf(stderr, "[openlr2-web] warning: /persist is not available, using current directory\n");
    }
    setenv("OPENLR2_NO_CD", "1", 1);
    BootstrapConfig();
    {
        std::unique_ptr<game> g(new game());
        if (!ReadConfig(g.get(), "LR2files/Config/config.xml") ||
            !EnsureScoreDatabase(g->config.player.id.body, g->config.player.passMD5.body)) {
            fprintf(stderr, "[openlr2-web] Cannot initialize player configuration or score database. Back up your files and check Config/config.xml and Database/Score.\n");
            return 1;
        }
        web_preview_config_diagnostic(g->config.select.isPreview ? 1 : 0);
        web_preview_config_diagnostic(g->config.select.isPreview ? 1 : 0);
    }

    char arg0[] = "openlr2";
    char* argv[] = {arg0, nullptr};
    return openlr2_upstream_main(1, argv);
}
