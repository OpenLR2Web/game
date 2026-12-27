cmake_minimum_required(VERSION 3.29)
project(OpenLR2Web LANGUAGES C CXX)

# Reproducible Emscripten build of OpenLR2.
# Configure with: emcmake cmake -S web -B build-web -G Ninja -DCMAKE_BUILD_TYPE=Release

set(CMAKE_CXX_SCAN_FOR_MODULES OFF)
set(REPO_ROOT ${CMAKE_CURRENT_SOURCE_DIR}/..)
set(LR2_DIR ${REPO_ROOT}/LR2)

set(OPENLR2_ENGINE_SOURCES
    ${LR2_DIR}/En_audio.cpp
    ${LR2_DIR}/En_dbio.cpp
    ${LR2_DIR}/En_fileutil.cpp
    ${LR2_DIR}/En_graphic.cpp
    ${LR2_DIR}/En_input.cpp
    ${LR2_DIR}/En_recordmovie.cpp
    ${LR2_DIR}/En_timer.cpp
    ${LR2_DIR}/En_value.cpp
    ${LR2_DIR}/En_xml.cpp
    ${LR2_DIR}/LR2_audio.cpp
    ${LR2_DIR}/LR2_bmsload.cpp
    ${LR2_DIR}/LR2_configsave.cpp
    ${LR2_DIR}/LR2_customir.cpp
    ${LR2_DIR}/LR2_gameloop.cpp
    ${LR2_DIR}/LR2_ghost.cpp
    ${LR2_DIR}/LR2_ir.cpp
    ${LR2_DIR}/LR2_makemp3.cpp
    ${LR2_DIR}/LR2_replay.cpp
    ${LR2_DIR}/LR2_skindraw.cpp
    ${LR2_DIR}/LR2_skinload.cpp
    ${LR2_DIR}/LR2_skinmanage.cpp
    ${LR2_DIR}/LR2_skinobject.cpp
    ${LR2_DIR}/LR2_songmanage.cpp
    ${LR2_DIR}/LR2_statlong.cpp
    ${LR2_DIR}/LR2_statplay.cpp
    ${LR2_DIR}/LR2_version.cpp
    ${LR2_DIR}/Scene02_Songselect.cpp
    ${LR2_DIR}/Scene03_Decide.cpp
    ${LR2_DIR}/Scene04_Play.cpp
    ${LR2_DIR}/Scene05_Result.cpp
    ${LR2_DIR}/Scene06_Keyconfig.cpp
    ${LR2_DIR}/Scene07_Skinselect.cpp
    ${LR2_DIR}/Scene08_Lunaris.cpp
    ${LR2_DIR}/Scene09_Po4menu.cpp
    ${LR2_DIR}/Scene10_Po4decide.cpp
    ${LR2_DIR}/Scene11_Po4select.cpp
    ${LR2_DIR}/Scene13_Courseresult.cpp
    ${LR2_DIR}/strclass.cpp
)

set(OPENLR2_PLATFORM_SOURCES
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/web_main.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/dxlib_web.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/fmod_web.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/web_audio_fallback.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/web_fs.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/dxa.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src/iconv_cp932.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/third_party/stb_impl.cpp
)

set(OPENLR2_DEP_SOURCES
    ${REPO_ROOT}/dep/sqlite/sqlite3.c
    ${REPO_ROOT}/dep/tinyxml/tinystr.cpp
    ${REPO_ROOT}/dep/tinyxml/tinyxml.cpp
    ${REPO_ROOT}/dep/tinyxml/tinyxmlerror.cpp
    ${REPO_ROOT}/dep/tinyxml/tinyxmlparser.cpp
    ${REPO_ROOT}/dep/md5/md5.cpp
)

add_executable(openlr2
    ${OPENLR2_PLATFORM_SOURCES}
    ${OPENLR2_DEP_SOURCES}
    ${OPENLR2_ENGINE_SOURCES}
    ${LR2_DIR}/Main.cpp
)

target_compile_features(openlr2 PRIVATE cxx_std_23)
set_target_properties(openlr2 PROPERTIES C_STANDARD 11)

# Upstream main() becomes openlr2_upstream_main(); web_main.cpp provides main().
set_source_files_properties(${LR2_DIR}/Main.cpp PROPERTIES COMPILE_DEFINITIONS "main=openlr2_upstream_main")

target_include_directories(openlr2 PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/include
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/third_party
    ${CMAKE_CURRENT_SOURCE_DIR}/platform/src
    ${LR2_DIR}
    ${REPO_ROOT}/dep
    ${REPO_ROOT}/dep/tinyxml
    ${REPO_ROOT}/dep/sqlite
    ${REPO_ROOT}/dep/md5
    ${REPO_ROOT}/dep/FMOD
)

target_compile_options(openlr2 PRIVATE
    -O2
    -fno-strict-aliasing
    -Wno-deprecated-declarations
    -Wno-unused-result
    -Wno-format-security
)

target_link_options(openlr2 PRIVATE
    -O2
    -sASYNCIFY=1
    -sASYNCIFY_STACK_SIZE=262144
    -sFORCE_FILESYSTEM=1 -sMODULARIZE=1 -sINVOKE_RUN=0
    -sEXPORT_NAME=createOpenLR2
    -sEXPORTED_RUNTIME_METHODS=FS,callMain,ccall,cwrap,HEAPU8 -sEXPORTED_FUNCTIONS=_main,_web_present_frame,_web_utf8_to_cp932,_web_write_config_utf8,_malloc,_free
    -sALLOW_MEMORY_GROWTH=1
    -sINITIAL_MEMORY=268435456
    -sSTACK_SIZE=33554432
    -sMIN_WEBGL_VERSION=1
    -sMAX_WEBGL_VERSION=2
    -sENVIRONMENT=web
    --preload-file ${CMAKE_CURRENT_SOURCE_DIR}/platform/third_party/MPLUS1p-Regular.ttf@/platform/MPLUS1p-Regular.ttf
)

set_target_properties(openlr2 PROPERTIES SUFFIX ".js")
set(OPENLR2_WEB_DIST ${CMAKE_BINARY_DIR}/dist)
