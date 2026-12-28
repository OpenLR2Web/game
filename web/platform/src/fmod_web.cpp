// FMOD 2.03 C API subset for the browser build, backed by Web Audio.
//
// Sound files are decoded with AudioContext.decodeAudioData (through Asyncify)
// and played with AudioBufferSourceNode -> GainNode graphs that mirror the
// FMOD channel group tree (master > bgm/key > stage). DSP effects other than
// pitch shift are accepted and stored but not audible in this build.

#include <fmod.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <emscripten.h>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include "web_audio_fallback.h"
#include "web_fs.h"

// ---------------------------------------------------------------------------
// JS bridge (implemented by web/site/js/audio.js via globalThis.__lr2Audio)
// ---------------------------------------------------------------------------
EM_ASYNC_JS(int, js_audio_decode, (const unsigned char* data, int len), {
    const A = globalThis.__lr2Audio;
    if (!A) return -1;
    try {
        const ab = HEAPU8.slice(data, data + len).buffer;
        return await A.decode(ab);
    } catch (e) {
        console.warn('[fmod_web] decode failed', e);
        return -1;
    }
});
EM_ASYNC_JS(void, js_audio_fallback_yield, (), {
    await new Promise(resolve => setTimeout(resolve, 0));
});
EM_ASYNC_JS(int, js_audio_decode_pcm, (const float* interleaved, int frames, int channels, int sampleRate), {
    const A = globalThis.__lr2Audio;
    if (!A || !interleaved || frames <= 0 || channels < 1 || channels > 2) return -1;
    try {
        const start = interleaved >> 2;
        return await A.decodePcm(HEAPF32.subarray(start, start + frames * channels), frames, channels, sampleRate);
    } catch (e) { console.warn('[fmod_web] PCM fallback rejected', e); return -1; }
});
EM_JS(int, js_audio_init, (), {
    const A = globalThis.__lr2Audio;
    if (!A) return 0;
    try { return A.init() ? 1 : 0; } catch (e) { console.warn(e); return 0; }
});
EM_JS(void, js_audio_close, (), {
    const A = globalThis.__lr2Audio;
    if (A) { try { A.close(); } catch (e) {} }
});
EM_JS(double, js_audio_buffer_duration_ms, (int bufferId), {
    const A = globalThis.__lr2Audio;
    if (!A) return 0.0;
    return A.bufferDurationMs(bufferId);
});
EM_JS(double, js_audio_buffer_sample_rate, (int bufferId), {
    const A = globalThis.__lr2Audio;
    if (!A) return 44100.0;
    return A.bufferSampleRate(bufferId);
});
EM_JS(int, js_audio_buffer_channels, (int bufferId), {
    const A = globalThis.__lr2Audio;
    if (!A) return 2;
    return A.bufferChannels(bufferId);
});
EM_JS(void, js_audio_release, (int bufferId), {
    const A = globalThis.__lr2Audio;
    if (A) A.release(bufferId);
});
EM_JS(int, js_audio_play, (int bufferId, int loop, double volume, int groupId), {
    const A = globalThis.__lr2Audio;
    if (!A) return -1;
    try { return A.play(bufferId, !!loop, volume, groupId); } catch (e) { console.warn(e); return -1; }
});
EM_JS(void, js_audio_stop, (int voiceId), {
    const A = globalThis.__lr2Audio;
    if (A) A.stop(voiceId);
});
EM_JS(int, js_audio_voice_active, (int voiceId), {
    const A = globalThis.__lr2Audio;
    if (!A) return 0;
    return A.voiceActive(voiceId) ? 1 : 0;
});
EM_JS(double, js_audio_voice_position_ms, (int voiceId), {
    const A = globalThis.__lr2Audio;
    if (!A) return 0.0;
    return A.voicePositionMs(voiceId);
});
EM_JS(void, js_audio_channel_volume, (int voiceId, double volume), {
    const A = globalThis.__lr2Audio;
    if (A) A.setVoiceVolume(voiceId, volume);
});
EM_JS(void, js_audio_channel_pitch, (int voiceId, double pitch), {
    const A = globalThis.__lr2Audio;
    if (A) A.setVoicePitch(voiceId, pitch);
});
EM_JS(void, js_audio_channel_group, (int voiceId, int groupId), {
    const A = globalThis.__lr2Audio;
    if (A) A.setVoiceGroup(voiceId, groupId);
});
EM_JS(int, js_audio_group_create, (const char* name), {
    const A = globalThis.__lr2Audio;
    if (!A) return 0;
    return A.createGroup(name ? UTF8ToString(name) : "");
});
EM_JS(void, js_audio_group_parent, (int parentId, int childId), {
    const A = globalThis.__lr2Audio;
    if (A) A.setGroupParent(childId, parentId);
});
EM_JS(void, js_audio_group_volume, (int groupId, double volume), {
    const A = globalThis.__lr2Audio;
    if (A) A.setGroupVolume(groupId, volume);
});
EM_JS(void, js_audio_group_pitch, (int groupId, double pitch), {
    const A = globalThis.__lr2Audio;
    if (A) A.setGroupPitch(groupId, pitch);
});
EM_JS(void, js_audio_group_dsp_pitch, (int groupId, double pitch), {
    const A = globalThis.__lr2Audio;
    if (A) A.setGroupDspPitch(groupId, pitch);
});
EM_JS(void, js_audio_dsp_attach, (int groupId, int dspId, int type, int active, int bypass), {
    const A = globalThis.__lr2Audio;
    if (A) A.attachDsp(groupId, dspId, type, active, bypass);
});
EM_JS(void, js_audio_dsp_remove, (int groupId, int dspId), {
    const A = globalThis.__lr2Audio;
    if (A) A.removeDsp(groupId, dspId);
});
EM_JS(void, js_audio_dsp_state, (int dspId, int active, int bypass), {
    const A = globalThis.__lr2Audio;
    if (A) A.setDspState(dspId, active, bypass);
});
EM_JS(void, js_audio_dsp_parameter, (int dspId, int index, double value), {
    const A = globalThis.__lr2Audio;
    if (A) A.setDspParameter(dspId, index, value);
});
EM_JS(void, js_audio_group_stop, (int groupId), {
    const A = globalThis.__lr2Audio;
    if (A) A.stopGroup(groupId);
});

// ---------------------------------------------------------------------------
// Concrete FMOD objects
// ---------------------------------------------------------------------------
struct FMOD_SYSTEM {
    int initialized = 0;
};

struct FMOD_SOUND {
    int jsBufferId = -1;
    double lengthMs = 0.0;
    double sampleRate = 44100.0;
    int channels = 2;
    bool loop = false;
};

struct FMOD_CHANNELGROUP {
    int id = 1;
};

struct FMOD_CHANNEL {
    int voiceId = 0;
    FMOD_SOUND* sound = nullptr;
    bool playing = false;
    float volume = 1.0f;
    int groupId = 1;
};

struct FMOD_DSP {
    int id = 0;
    FMOD_DSP_TYPE type = FMOD_DSP_TYPE_UNKNOWN;
    bool active = true;
    bool bypass = false;
    int groupId = 1;
    float pitch = 1.0f;
    bool attached = false;
    std::unordered_map<int, float> floatParameters;
    std::unordered_map<int, int> intParameters;
};

namespace {
std::vector<std::unique_ptr<FMOD_CHANNEL>> g_channels;
std::vector<std::unique_ptr<FMOD_CHANNELGROUP>> g_groups;
std::vector<std::unique_ptr<FMOD_DSP>> g_dsps;
FMOD_CHANNELGROUP g_masterGroup;
int g_nextDspId = 1;
} // namespace

extern "C" {

FMOD_RESULT F_API FMOD_System_Create(FMOD_SYSTEM** system, unsigned int headerversion)
{
    (void)headerversion;
    if (!system) return FMOD_ERR_INVALID_PARAM;
    *system = new FMOD_SYSTEM();
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_Release(FMOD_SYSTEM* system)
{
    if (!system) return FMOD_ERR_INVALID_PARAM;
    js_audio_close();
    delete system;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_SetOutput(FMOD_SYSTEM* system, FMOD_OUTPUTTYPE output)
{
    (void)system;
    (void)output;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_GetNumDrivers(FMOD_SYSTEM* system, int* numdrivers)
{
    (void)system;
    if (numdrivers) *numdrivers = 1;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_GetDriverInfo(FMOD_SYSTEM* system, int id, char* name, int namelen, FMOD_GUID* guid,
                                            int* systemrate, FMOD_SPEAKERMODE* speakermode, int* speakermodechannels)
{
    (void)system;
    (void)id;
    if (name && namelen > 0) {
        const char* n = "Web Audio";
        strncpy(name, n, size_t(namelen - 1));
        name[namelen - 1] = '\0';
    }
    if (guid) memset(guid, 0, sizeof(*guid));
    if (systemrate) *systemrate = 48000;
    if (speakermode) *speakermode = FMOD_SPEAKERMODE_STEREO;
    if (speakermodechannels) *speakermodechannels = 2;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_SetDriver(FMOD_SYSTEM* system, int driver)
{
    (void)system;
    (void)driver;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_SetSoftwareChannels(FMOD_SYSTEM* system, int numsoftwarechannels)
{
    (void)system;
    (void)numsoftwarechannels;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_SetSoftwareFormat(FMOD_SYSTEM* system, int samplerate, FMOD_SPEAKERMODE speakermode,
                                                int numrawspeakers)
{
    (void)system;
    (void)samplerate;
    (void)speakermode;
    (void)numrawspeakers;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_SetDSPBufferSize(FMOD_SYSTEM* system, unsigned int bufferlength, int numbuffers)
{
    (void)system;
    (void)bufferlength;
    (void)numbuffers;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_Init(FMOD_SYSTEM* system, int maxchannels, FMOD_INITFLAGS flags, void* extradriverdata)
{
    (void)maxchannels;
    (void)flags;
    (void)extradriverdata;
    if (!system) return FMOD_ERR_INVALID_PARAM;
    if (!js_audio_init()) {
        fprintf(stderr, "[fmod_web] audio init failed\n");
        return FMOD_ERR_INITIALIZATION;
    }
    system->initialized = 1;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_Close(FMOD_SYSTEM* system)
{
    if (!system) return FMOD_ERR_INVALID_PARAM;
    js_audio_close();
    system->initialized = 0;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_Update(FMOD_SYSTEM* system)
{
    (void)system;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_CreateSound(FMOD_SYSTEM* system, const char* name_or_data, FMOD_MODE mode,
                                          FMOD_CREATESOUNDEXINFO* exinfo, FMOD_SOUND** sound)
{
    (void)system;
    (void)exinfo;
    if (!name_or_data || !sound) return FMOD_ERR_INVALID_PARAM;
    std::vector<uint8_t> bytes;
    if (!web::ReadFile(name_or_data, bytes)) return FMOD_ERR_FILE_NOTFOUND;
    if (bytes.size() > 64u * 1024u * 1024u) {
        fprintf(stderr, "[fmod_web] local audio exceeds 64 MiB decode limit\n");
        return FMOD_ERR_FORMAT;
    }
    int bufferId = js_audio_decode(bytes.data(), int(bytes.size()));
    if (bufferId < 0) {
        openlr2_web::DecodedAudioFallback decoded;
        std::string error;
        if (openlr2_web::DecodeAudioFallback(bytes.data(), bytes.size(), decoded, error, []() { js_audio_fallback_yield(); })) {
            bufferId = js_audio_decode_pcm(decoded.interleaved.data(), int(decoded.frames), int(decoded.channels), int(decoded.sampleRate));
            if (bufferId >= 0) {
                fprintf(stderr, "[fmod_web] decoded local fallback %s (%u Hz, %u ch)\n", decoded.format.c_str(), decoded.sampleRate, decoded.channels);
            } else {
                error = "Web Audio rejected decoded PCM buffer";
            }
        }
        if (bufferId < 0) {
            fprintf(stderr, "[fmod_web] unsupported/failed local audio decode: %s\n", error.c_str());
            return FMOD_ERR_FORMAT;
        }
    }
    auto* s = new FMOD_SOUND();
    s->jsBufferId = bufferId;
    s->lengthMs = js_audio_buffer_duration_ms(bufferId);
    s->sampleRate = js_audio_buffer_sample_rate(bufferId);
    s->channels = js_audio_buffer_channels(bufferId);
    s->loop = (mode & FMOD_LOOP_NORMAL) != 0;
    *sound = s;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_CreateDSPByType(FMOD_SYSTEM* system, FMOD_DSP_TYPE type, FMOD_DSP** dsp)
{
    (void)system;
    if (!dsp) return FMOD_ERR_INVALID_PARAM;
    auto d = std::make_unique<FMOD_DSP>();
    d->id = g_nextDspId++;
    d->type = type;
    d->active = true;
    d->pitch = 1.0f;
    FMOD_DSP* ptr = d.get();
    g_dsps.push_back(std::move(d));
    *dsp = ptr;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_CreateChannelGroup(FMOD_SYSTEM* system, const char* name, FMOD_CHANNELGROUP** channelgroup)
{
    (void)system;
    if (!channelgroup) return FMOD_ERR_INVALID_PARAM;
    auto g = std::make_unique<FMOD_CHANNELGROUP>();
    g->id = js_audio_group_create(name ? name : "");
    if (g->id <= 0) g->id = 1;
    FMOD_CHANNELGROUP* ptr = g.get();
    g_groups.push_back(std::move(g));
    *channelgroup = ptr;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_PlaySound(FMOD_SYSTEM* system, FMOD_SOUND* sound, FMOD_CHANNELGROUP* channelgroup,
                                        FMOD_BOOL paused, FMOD_CHANNEL** channel)
{
    (void)system;
    (void)paused;
    if (!sound || !channel) return FMOD_ERR_INVALID_PARAM;
    auto ch = std::make_unique<FMOD_CHANNEL>();
    ch->volume = 1.0f;
    ch->groupId = channelgroup ? channelgroup->id : 1;
    ch->sound = sound;
    ch->voiceId = js_audio_play(sound->jsBufferId, sound->loop ? 1 : 0, double(ch->volume), ch->groupId);
    ch->playing = ch->voiceId > 0;
    FMOD_CHANNEL* ptr = ch.get();
    g_channels.push_back(std::move(ch));
    *channel = ptr;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_System_GetMasterChannelGroup(FMOD_SYSTEM* system, FMOD_CHANNELGROUP** channelgroup)
{
    (void)system;
    if (!channelgroup) return FMOD_ERR_INVALID_PARAM;
    *channelgroup = &g_masterGroup;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Sound_Release(FMOD_SOUND* sound)
{
    if (!sound) return FMOD_ERR_INVALID_PARAM;
    js_audio_release(sound->jsBufferId);
    delete sound;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Sound_Lock(FMOD_SOUND* sound, unsigned int offset, unsigned int length, void** ptr1, void** ptr2,
                                  unsigned int* len1, unsigned int* len2)
{
    (void)sound;
    (void)offset;
    (void)length;
    if (ptr1) *ptr1 = nullptr;
    if (ptr2) *ptr2 = nullptr;
    if (len1) *len1 = 0;
    if (len2) *len2 = 0;
    return FMOD_ERR_INVALID_PARAM;
}

FMOD_RESULT F_API FMOD_Sound_Unlock(FMOD_SOUND* sound, void* ptr1, void* ptr2, unsigned int len1, unsigned int len2)
{
    (void)sound;
    (void)ptr1;
    (void)ptr2;
    (void)len1;
    (void)len2;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Sound_GetDefaults(FMOD_SOUND* sound, float* frequency, int* priority)
{
    if (!sound) return FMOD_ERR_INVALID_PARAM;
    if (frequency) *frequency = static_cast<float>(sound->sampleRate);
    if (priority) *priority = 128;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Sound_GetLength(FMOD_SOUND* sound, unsigned int* length, FMOD_TIMEUNIT lengthtype)
{
    if (!sound || !length) return FMOD_ERR_INVALID_PARAM;
    if (lengthtype == FMOD_TIMEUNIT_MS) *length = static_cast<unsigned int>(sound->lengthMs + 0.5);
    else if (lengthtype == FMOD_TIMEUNIT_PCM) {
        *length = static_cast<unsigned int>(sound->lengthMs * sound->sampleRate / 1000.0 + 0.5);
    }
    else if (lengthtype == FMOD_TIMEUNIT_PCMBYTES) {
        *length = static_cast<unsigned int>(sound->lengthMs * sound->sampleRate / 1000.0 * sound->channels * 2.0 + 0.5);
    }
    else *length = static_cast<unsigned int>(sound->lengthMs * sound->sampleRate / 1000.0 + 0.5);
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Sound_GetFormat(FMOD_SOUND* sound, FMOD_SOUND_TYPE* type, FMOD_SOUND_FORMAT* format,
                                       int* channels, int* bits)
{
    (void)sound;
    if (type) *type = FMOD_SOUND_TYPE_UNKNOWN;
    if (format) *format = FMOD_SOUND_FORMAT_PCM16;
    if (channels) *channels = sound ? sound->channels : 2;
    if (bits) *bits = 16;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_Stop(FMOD_CHANNEL* channel)
{
    if (!channel) return FMOD_ERR_INVALID_PARAM;
    if (channel->voiceId > 0) js_audio_stop(channel->voiceId);
    channel->playing = false;
    channel->sound = nullptr;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_SetVolume(FMOD_CHANNEL* channel, float volume)
{
    if (!channel) return FMOD_ERR_INVALID_PARAM;
    channel->volume = volume;
    if (channel->voiceId > 0) js_audio_channel_volume(channel->voiceId, double(volume));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_SetPitch(FMOD_CHANNEL* channel, float pitch)
{
    if (!channel) return FMOD_ERR_INVALID_PARAM;
    if (channel->voiceId > 0) js_audio_channel_pitch(channel->voiceId, double(pitch));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_AddDSP(FMOD_CHANNEL* channel, int index, FMOD_DSP* dsp)
{
    (void)channel;
    (void)index;
    (void)dsp;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_RemoveDSP(FMOD_CHANNEL* channel, FMOD_DSP* dsp)
{
    (void)channel;
    (void)dsp;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_GetPosition(FMOD_CHANNEL* channel, unsigned int* position, FMOD_TIMEUNIT postype)
{
    if (!channel || !position) return FMOD_ERR_INVALID_PARAM;
    double ms = channel->voiceId > 0 ? js_audio_voice_position_ms(channel->voiceId) : 0.0;
    if (postype == FMOD_TIMEUNIT_MS) *position = static_cast<unsigned int>(ms < 0 ? 0 : ms);
    else if (postype == FMOD_TIMEUNIT_PCMBYTES && channel->sound) {
        *position = static_cast<unsigned int>(ms * channel->sound->sampleRate / 1000.0 * channel->sound->channels * 2.0);
    }
    else if (channel->sound) {
        *position = static_cast<unsigned int>(ms * channel->sound->sampleRate / 1000.0);
    }
    else *position = 0;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_SetChannelGroup(FMOD_CHANNEL* channel, FMOD_CHANNELGROUP* channelgroup)
{
    if (!channel) return FMOD_ERR_INVALID_PARAM;
    channel->groupId = channelgroup ? channelgroup->id : 1;
    if (channel->voiceId > 0) js_audio_channel_group(channel->voiceId, channel->groupId);
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_Channel_GetCurrentSound(FMOD_CHANNEL* channel, FMOD_SOUND** sound)
{
    if (!channel || !sound) return FMOD_ERR_INVALID_PARAM;
    if (channel->playing && channel->voiceId > 0 && !js_audio_voice_active(channel->voiceId)) {
        channel->playing = false;
        channel->sound = nullptr;
    }
    *sound = channel->playing ? channel->sound : nullptr;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_Stop(FMOD_CHANNELGROUP* channelgroup)
{
    if (!channelgroup) return FMOD_ERR_INVALID_PARAM;
    js_audio_group_stop(channelgroup->id);
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_SetVolume(FMOD_CHANNELGROUP* channelgroup, float volume)
{
    if (!channelgroup) return FMOD_ERR_INVALID_PARAM;
    js_audio_group_volume(channelgroup->id, double(volume));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_SetPitch(FMOD_CHANNELGROUP* channelgroup, float pitch)
{
    if (!channelgroup) return FMOD_ERR_INVALID_PARAM;
    js_audio_group_pitch(channelgroup->id, double(pitch));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_AddDSP(FMOD_CHANNELGROUP* channelgroup, int index, FMOD_DSP* dsp)
{
    (void)index;
    if (!channelgroup || !dsp) return FMOD_ERR_INVALID_PARAM;
    dsp->groupId = channelgroup->id;
    dsp->attached = true;
    js_audio_dsp_attach(dsp->groupId, dsp->id, static_cast<int>(dsp->type), dsp->active ? 1 : 0, dsp->bypass ? 1 : 0);
    for (const auto& parameter : dsp->floatParameters) {
        js_audio_dsp_parameter(dsp->id, parameter.first, static_cast<double>(parameter.second));
    }
    for (const auto& parameter : dsp->intParameters) {
        js_audio_dsp_parameter(dsp->id, parameter.first, static_cast<double>(parameter.second));
    }
    if (dsp->type == FMOD_DSP_TYPE_PITCHSHIFT) {
        js_audio_group_dsp_pitch(dsp->groupId, dsp->active && !dsp->bypass ? double(dsp->pitch) : 1.0);
    }
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_RemoveDSP(FMOD_CHANNELGROUP* channelgroup, FMOD_DSP* dsp)
{
    if (!channelgroup || !dsp) return FMOD_ERR_INVALID_PARAM;
    if (dsp->attached) js_audio_dsp_remove(channelgroup->id, dsp->id);
    dsp->attached = false;
    if (dsp->type == FMOD_DSP_TYPE_PITCHSHIFT) js_audio_group_dsp_pitch(channelgroup->id, 1.0);
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_Release(FMOD_CHANNELGROUP* channelgroup)
{
    (void)channelgroup;
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_ChannelGroup_AddGroup(FMOD_CHANNELGROUP* channelgroup, FMOD_CHANNELGROUP* group,
                                             FMOD_BOOL propagatedspclock, FMOD_DSPCONNECTION** connection)
{
    (void)propagatedspclock;
    if (connection) *connection = nullptr;
    if (!channelgroup || !group) return FMOD_ERR_INVALID_PARAM;
    js_audio_group_parent(channelgroup->id, group->id);
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_Release(FMOD_DSP* dsp)
{
    if (!dsp) return FMOD_ERR_INVALID_PARAM;
    if (dsp->attached) {
        js_audio_dsp_remove(dsp->groupId, dsp->id);
        dsp->attached = false;
    }
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_SetActive(FMOD_DSP* dsp, FMOD_BOOL active)
{
    if (!dsp) return FMOD_ERR_INVALID_PARAM;
    dsp->active = active != 0;
    js_audio_dsp_state(dsp->id, dsp->active ? 1 : 0, dsp->bypass ? 1 : 0);
    if (dsp->type == FMOD_DSP_TYPE_PITCHSHIFT) {
        js_audio_group_dsp_pitch(dsp->groupId, dsp->active && !dsp->bypass ? double(dsp->pitch) : 1.0);
    }
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_SetBypass(FMOD_DSP* dsp, FMOD_BOOL bypass)
{
    if (dsp) {
        dsp->bypass = bypass != 0;
        js_audio_dsp_state(dsp->id, dsp->active ? 1 : 0, dsp->bypass ? 1 : 0);
        if (dsp->type == FMOD_DSP_TYPE_PITCHSHIFT) {
            js_audio_group_dsp_pitch(dsp->groupId, dsp->active && !dsp->bypass ? double(dsp->pitch) : 1.0);
        }
    }
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_SetParameterFloat(FMOD_DSP* dsp, int index, float value)
{
    if (!dsp) return FMOD_ERR_INVALID_PARAM;
    dsp->floatParameters[index] = value;
    if (dsp->type == FMOD_DSP_TYPE_PITCHSHIFT && index == FMOD_DSP_PITCHSHIFT_PITCH) {
        dsp->pitch = value;
        if (dsp->active && !dsp->bypass) js_audio_group_dsp_pitch(dsp->groupId, double(value));
    }
    if (dsp->attached) js_audio_dsp_parameter(dsp->id, index, static_cast<double>(value));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_SetParameterInt(FMOD_DSP* dsp, int index, int value)
{
    if (!dsp) return FMOD_ERR_INVALID_PARAM;
    dsp->intParameters[index] = value;
    if (dsp->attached) js_audio_dsp_parameter(dsp->id, index, static_cast<double>(value));
    return FMOD_OK;
}

FMOD_RESULT F_API FMOD_DSP_GetType(FMOD_DSP* dsp, FMOD_DSP_TYPE* type)
{
    if (!dsp || !type) return FMOD_ERR_INVALID_PARAM;
    *type = dsp->type;
    return FMOD_OK;
}

} // extern "C"
