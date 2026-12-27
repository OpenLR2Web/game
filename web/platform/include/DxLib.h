#pragma once
// DxLib 3.25a compatible subset for the Emscripten browser build of OpenLR2.
//
// This header replaces the Windows DxLib SDK headers. It declares only the
// types, constants and functions used by the OpenLR2 engine. The
// implementation lives in web/platform/src/dxlib_web.cpp and renders with
// WebGL (GLES2 API), decodes images with stb_image and rasterises TrueType
// text with stb_truetype. DXA archives are read natively (see dxa.cpp).

#include <cstddef>
#include <cstdint>

#ifndef TRUE
#define TRUE 1
#endif
#ifndef FALSE
#define FALSE 0
#endif

#ifndef DX_CHAR
typedef char DX_CHAR;
#endif

// Windows-like integer types used by the upstream engine sources (normally
// provided by DxLib's platform headers on Windows / Linux).
#ifndef _WIN32
typedef unsigned long DWORD;
typedef unsigned short WORD;
typedef unsigned char BYTE;
typedef uintptr_t DWORD_PTR;
typedef int BOOL;
#endif

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
#define DX_SCREEN_FRONT (0xfffffffc)
#define DX_SCREEN_BACK (0xfffffffe)

#define DX_CHARCODEFORMAT_SHIFTJIS 932
#define DX_CHARCODEFORMAT_UTF8 65001

#define DX_CHARSET_UTF8 7

#define DX_DIRECT3D_NONE 0
#define DX_DIRECT3D_9 1
#define DX_DIRECT3D_9EX 2
#define DX_DIRECT3D_11 3

#define DX_BLENDMODE_NOBLEND 0
#define DX_BLENDMODE_ALPHA 1
#define DX_BLENDMODE_ADD 2
#define DX_BLENDMODE_SUB 3
#define DX_BLENDMODE_MUL 4
#define DX_BLENDMODE_SUB2 5
#define DX_BLENDMODE_XOR 6
#define DX_BLENDMODE_DESTCOLOR 8
#define DX_BLENDMODE_INVDESTCOLOR 9
#define DX_BLENDMODE_INVSRC 10
#define DX_BLENDMODE_MULA 11

#define DX_FSRESOLUTIONMODE_BORDERLESS_WINDOW 0
#define DX_FSRESOLUTIONMODE_DESKTOP 1
#define DX_FSRESOLUTIONMODE_NATIVE 2
#define DX_FSRESOLUTIONMODE_MAXIMUM 3

#define DX_FSSCALINGMODE_NEAREST 0
#define DX_FSSCALINGMODE_LINEAR 1

#define DX_DRAWMODE_NEAREST 0
#define DX_DRAWMODE_BILINEAR 1
#define DX_PLAYTYPE_BACK 0
#define DX_PLAYTYPE_LOOP 1
#define DX_PLAYTYPE_NORMAL 3

#define DX_FONTTYPE_NORMAL 0x00
#define DX_FONTTYPE_ANTIALIASING 0x02
#define DX_FONTTYPE_ANTIALIASING_EDGE 0x03

#include "DxKeyInput.inc"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
struct DATEDATA {
    int Year;
    int Mon;
    int Day;
    int Hour;
    int Min;
    int Sec;
};

struct VECTOR {
    float x, y, z;
};

typedef unsigned int COLOR_U_8;

struct IMEINPUTCLAUSEDATA {
    int Position;
    int Length;
};

struct IMEINPUTDATA {
    const char* InputString;
    int CursorPosition;
    const IMEINPUTCLAUSEDATA* ClauseData;
    int ClauseNum;
    int SelectClause;
    int CandidateNum;
    const char* const* CandidateList;
    int SelectCandidate;
    int ConvertFlag;
};

struct DINPUT_JOYSTATE {
    int X;
    int Y;
    int Z;
    int Rx;
    int Ry;
    int Rz;
    int Slider[2];
    unsigned int POV[4];
    unsigned char Buttons[32];
};

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------
extern "C" {
}

int DxLib_Init();
int DxLib_End();
int ProcessMessage();
int ScreenFlip();
int ClsDrawScreen();

int SetGraphMode(int SizeX, int SizeY, int ColorBitDepth, int RefreshRate);
int ChangeWindowMode(int Flag);
int GetWindowModeFlag();
int SetWindowSizeChangeEnableFlag(int Flag, int FitScreen);
int SetWindowSizeExtendRate(double ExRateX, double ExRateY = -1.0);
int SetWindowPosition(int x, int y);
int GetWindowPosition(int* x, int* y);
int GetWindowSize(int* x, int* y);
int SetMainWindowText(const char* Text);
int SetAlwaysRunFlag(int Flag);
int SetOutApplicationLogValidFlag(int Flag);
int SetSysCommandOffFlag(int Flag, int Reserved);
int SetLogFontSize(int Size);
int ChangeFont(const char* FontName, int Size);
int SetNotSoundFlag(int Flag);
int SetMultiThreadFlag(int Flag);
int SetUseTSFFlag(int Flag);
int SetUseFPUPreserveFlag(int Flag);
int SetUseDirectInputFlag(int Flag);
int SetUse3DFlag(int Flag);
int SetUseTimeStampFlag(int Flag);
int SetUseASyncLoadFlag(int Flag);
int SetUseCharCodeFormat(int Format);
int SetFontCharCodeFormat(int Format);
int SetUseDirect3DVersion(int Version);
int GetUseDirect3DVersion();
int SetFullScreenResolutionMode(int Mode);
int GetUseFullScreenResolutionMode();
int SetFullScreenScalingMode(int Mode, int FitScaling);
int SetUseDisplayIndex(int Index);
int SetUseDirectDrawDeviceIndex(int Index);
int GetDirectDrawDeviceNum();
int GetDisplayNum();
int GetDisplayInfo(int DisplayIndex, int* DesktopRectX, int* DesktopRectY, int* DesktopSizeX, int* DesktopSizeY,
                   int* IsPrimary, int* DesktopRefreshRate = nullptr);
int SetUseJoypadDeviceChangeResyncFlag(int Flag);
int SetJoypadDefaultDeadZoneAll(float DeadZone);
int SetMouseDispFlag(int Flag);
int SetASyncLoadFinishDeleteFlag(int Handle);
int WaitTimer(int WaitTime);
int GetRefreshRate();
int GetWaitVSyncFlag();
int SetWaitVSyncFlag(int Flag);
int SetClipboardText(const char* Text);

// Input
int GetHitKeyStateAll(char* KeyStateArray);
int GetMousePoint(int* XBuf, int* YBuf);
int GetMouseInput();
int GetMouseWheelRotVol(int CounterReset = TRUE);
int GetJoypadDirectInputState(int InputType, DINPUT_JOYSTATE* DInputState);
int GetWindowActiveFlag();
int GetKeyInputModeStr(char* Buffer);
int GetIMEInputModeStr(char* Buffer);
int InitKeyInput();
int MakeKeyInput(std::size_t MaxStrLength, int CancelValidFlag, int SingleCharOnlyFlag, int NumCharOnlyFlag,
                 int DoubleCharOnlyFlag = FALSE, int EnableNewLineFlag = FALSE);
int DeleteKeyInput(int InputHandle);
int SetActiveKeyInput(int InputHandle);
int SetKeyInputString(const char* String, int InputHandle);
int GetKeyInputString(char* StrBuffer, int InputHandle);
int GetKeyInputCursorPosition(int InputHandle);
int CheckKeyInput(int InputHandle);
int SetKeyInputStringFont(int FontHandle);
int DrawKeyInputString(int x, int y, int InputHandle, int DrawCandidateList = TRUE);
const IMEINPUTDATA* GetIMEInputData();

// Movie playback (browser build supports browser-native local video formats)
int PlayMovieToGraph(int GraphHandle, int PlayType = DX_PLAYTYPE_BACK, int SysPlay = 0);
int PauseMovieToGraph(int GraphHandle, int SysPause = 0);
int SeekMovieToGraph(int GraphHandle, int Time);
int SetPlaySpeedRateMovieToGraph(int GraphHandle, double SpeedRate);
int SetMovieVolumeToGraph(int Volume, int GraphHandle);

// Random / time
int GetRand(int Max);
int SRand(unsigned int Seed);
int GetDateTime(DATEDATA* DateBuf);

// Graphics handles
int LoadGraph(const char* FileName, int NotUse3DFlag = FALSE);
int LoadSoftImageWithStrLen(const char* FileName, std::size_t FileNameLength);
int DeleteSoftImage(int SIHandle);
int ReCreateGraphFromSoftImage(int SIHandle, int GrHandle);
int MakeGraph(int SizeX, int SizeY, int NotUse3DFlag = FALSE);
int MakeScreen(int SizeX, int SizeY, int UseAlphaChannel = FALSE);
int DerivationGraph(int SrcX, int SrcY, int Width, int Height, int SrcGraphHandle);
int DeleteGraph(int GrHandle);
int GetGraphSize(int GrHandle, int* SizeXBuf, int* SizeYBuf);
int GetDrawScreenGraph(int x1, int y1, int x2, int y2, int GrHandle, int UseClientFlag = TRUE);
int GetDrawScreenSize(int* XBuf, int* YBuf);
int SetDrawScreen(int DrawScreen);
int GetDrawScreen();
int SaveDrawScreenToPNG(int x1, int y1, int x2, int y2, const char* FileName, int CompressionLevel = -1);
int SetTransColor(int Red, int Green, int Blue);
int GetTransColor(int* Red, int* Green, int* Blue);
int SetDrawBlendMode(int BlendMode, int BlendParam);
int GetDrawBlendMode(int* BlendMode, int* BlendParam);
int SetDrawBright(int RedBright, int GreenBright, int BlueBright);
int SetDrawMode(int DrawMode);
int SetDrawArea(int x1, int y1, int x2, int y2);
int SetDrawAreaFull();
int SetDrawZ(float Z);
int CheckHandleASyncLoad(int Handle);

// Drawing
int DrawGraph(int x, int y, int GrHandle, int TransFlag);
int DrawExtendGraph(int x1, int y1, int x2, int y2, int GrHandle, int TransFlag);
int DrawModiGraph(int x1, int y1, int x2, int y2, int x3, int y3, int x4, int y4, int GrHandle, int TransFlag);
int DrawBox(int x1, int y1, int x2, int y2, unsigned int Color, int FillFlag, int LineThickness = 1);
unsigned int GetColor(int Red, int Green, int Blue);

// Fonts / text
int CreateFontToHandle(const char* FontName, int Size, int Thick, int FontType = -1, int CharSet = -1,
                       int EdgeSize = -1, int Italic = FALSE, int Handle = -1);
int InitFontToHandle();
int DeleteFontToHandle(int FontHandle);
int GetFontStateToHandle(char* FontName, int* Size, int* Thick, int FontHandle, int* FontType = nullptr,
                         int* CharSet = nullptr, int* EdgeSize = nullptr, int* Italic = nullptr);
int GetDrawStringWidthToHandle(const char* String, int StrLen, int FontHandle, int VerticalFlag = FALSE);
int DrawStringToHandle(int x, int y, const char* String, unsigned int Color, int FontHandle,
                       unsigned int EdgeColor = 0, int VerticalFlag = FALSE);
int DrawExtendStringToHandle(int x, int y, double ExRateX, double ExRateY, const char* String,
                             unsigned int Color, int FontHandle, unsigned int EdgeColor = 0,
                             int VerticalFlag = FALSE);
int printfDx(const char* Format, ...);
int clsDx();

// Math helpers
int VectorRotationZ(VECTOR* Out, const VECTOR* In, double Angle);

// File read helpers (DxLib style, also resolve DXA archives)
int FileRead_open(const char* FilePath, int ASync = FALSE);
int FileRead_close(int FileHandle);
int FileRead_gets(char* Buffer, int BufferSize, int FileHandle);
int FileRead_read(void* Buffer, int ReadSize, int FileHandle);
long long FileRead_size(const char* FilePath);
long long FileRead_size_handle(int FileHandle);
int FileRead_seek(int FileHandle, long long Offset, int Origin);

// Log functions (implemented by the platform layer; originally in DxLib gateway)
int ErrorLogAdd(const char* String);
int ErrorLogFmtAdd(const char* Format, ...);
int ErrorLogTabAdd();
int ErrorLogTabSub();

// Sound (disableFmod fallback path)
int LoadSoundMem(const char* FileName, int BufferNum = 3, int SoundHandle = -1);
int DeleteSoundMem(int SoundHandle);
int PlaySoundMem(int SoundHandle, int PlayType, int TopPositionFlag = TRUE);
int StopSoundMem(int SoundHandle);
int ChangeVolumeSoundMem(float Volume, int SoundHandle);
int SetFrequencySoundMem(double Frequency, int SoundHandle);
int GetFrequencySoundMem(int SoundHandle);
int GetSoundTotalTime(int SoundHandle);
int GetSoundCurrentTime(int SoundHandle);

// Namespaced wrappers used by some upstream files
namespace DxLib {
int GetRefreshRate();
int GetWaitVSyncFlag();
int SetMouseDispFlag(int Flag);
} // namespace DxLib
