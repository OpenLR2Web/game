// Entry point for the browser build of OpenLR2.
//
// This file prepares the persistent virtual filesystem (bootstrap config +
// score database on first launch) and then calls the unmodified upstream
// OpenLR2 main() (compiled as openlr2_upstream_main).

#include "structure.h"
#include "LR2_configsave.h"
#include "iconv.h"

#include <sqlite3.h>
#include <emscripten.h>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

extern int openlr2_upstream_main(int argc, char** argv);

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

    if (needCfg) WriteText(cfgPath, "<?xml version=\"1.0\" encoding=\"shift_jis\"?>\n<config>\n</config>\n");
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
        g->config.system.thread = 0;
        g->config.system.highcolor = 0;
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
        g->config.sound.disableFmod = false;
        g->config.select.isPreview = true;
        WriteConfigXml(g.get(), cfgPath);
    }
    if (needOlr) {
        g->config.system.screenmode = 1;
        g->config.system.resolution = 0;
        WriteOpenLr2ConfigXml(g.get(), olrPath);
    }
}

void EnsureScoreDatabase(const char* playerId)
{
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::create_directories("LR2files/Database/Score", ec);
    char path[512];
    snprintf(path, sizeof(path), "LR2files/Database/Score/%s.db", playerId);
    if (Exists(path)) return;

    sqlite3* db = nullptr;
    if (sqlite3_open(path, &db) != SQLITE_OK) {
        fprintf(stderr, "[openlr2-web] cannot create score database %s\n", path);
        if (db) sqlite3_close(db);
        return;
    }
    const char* schema =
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
    char* err = nullptr;
    if (sqlite3_exec(db, schema, nullptr, nullptr, &err) != SQLITE_OK) {
        fprintf(stderr, "[openlr2-web] score schema error: %s\n", err ? err : "unknown");
        if (err) sqlite3_free(err);
    }
    // MD5("") = d41d8cd98f00b204e9800998ecf8427e
    char insert[1024];
    snprintf(insert, sizeof(insert),
             "INSERT OR IGNORE INTO player(id,hash,name,irid,irhash,playcount,clear,fail,perfect,great,good,bad,"
             "poor,playtime,combo,maxcombo,grade_7,grade_5,grade_14,grade_10,grade_9,trial,option,systemversion,"
             "gradeversion,trialversion,scorehash) VALUES('%s','d41d8cd98f00b204e9800998ecf8427e','%s','0','',"
             "0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,1,0,0,'');",
             playerId, playerId);
    err = nullptr;
    if (sqlite3_exec(db, insert, nullptr, nullptr, &err) != SQLITE_OK) {
        fprintf(stderr, "[openlr2-web] player insert error: %s\n", err ? err : "unknown");
        if (err) sqlite3_free(err);
    }
    sqlite3_close(db);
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
    char playerId[128] = "player";
    {
        std::unique_ptr<game> g(new game());
        if (ReadConfig(g.get(), "LR2files/Config/config.xml")) {
            if (g->config.player.id.length() > 0) {
                strncpy(playerId, g->config.player.id.body, sizeof(playerId) - 1);
                playerId[sizeof(playerId) - 1] = '\0';
            }
        }
    }
    EnsureScoreDatabase(playerId);
    EnsureScoreDatabase("player");

    char arg0[] = "openlr2";
    char* argv[] = {arg0, nullptr};
    return openlr2_upstream_main(1, argv);
}
