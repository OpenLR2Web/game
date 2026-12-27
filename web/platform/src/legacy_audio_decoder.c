#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/error.h>
#include <libavutil/mem.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>

#define LR2_AUDIO_MAX_INPUT (64u * 1024u * 1024u)
#define LR2_AUDIO_MAX_OUTPUT (24u * 1024u * 1024u)

typedef struct { uint8_t *bytes; size_t length, position; } AudioInput;
static AVFormatContext *afmt;
static AVIOContext *aio;
static AVCodecContext *acodec;
static AVPacket *apacket;
static AVFrame *aframe;
static SwrContext *aswr;
static AudioInput ainput;
static uint8_t *aowned;
static float *apcm;
static size_t apcm_capacity;
static uint32_t apcm_frames;
static int astream = -1, achannels, asample_rate, adrain;
static char aerror[256];

static void audio_error(const char *msg) {
  strncpy(aerror, msg ? msg : "compressed audio decode failed", sizeof(aerror) - 1);
  aerror[sizeof(aerror) - 1] = 0;
}
static int audio_read(void *opaque, uint8_t *out, int size) {
  AudioInput *in = (AudioInput *)opaque;
  size_t n;
  if (!in || size <= 0 || in->position >= in->length) return AVERROR_EOF;
  n = in->length - in->position;
  if (n > (size_t)size) n = (size_t)size;
  memcpy(out, in->bytes + in->position, n); in->position += n; return (int)n;
}
static int64_t audio_seek(void *opaque, int64_t offset, int whence) {
  AudioInput *in = (AudioInput *)opaque;
  int64_t base, target;
  if (!in) return AVERROR(EINVAL);
  if (whence & AVSEEK_SIZE) return (int64_t)in->length;
  whence &= ~AVSEEK_FORCE;
  if (whence == SEEK_SET) base = 0;
  else if (whence == SEEK_CUR) base = (int64_t)in->position;
  else if (whence == SEEK_END) base = (int64_t)in->length;
  else return AVERROR(EINVAL);
  target = base + offset;
  if (target < 0 || (uint64_t)target > in->length) return AVERROR(EINVAL);
  in->position = (size_t)target; return target;
}
void legacy_audio_close(void) {
  if (apacket) av_packet_free(&apacket);
  if (aframe) av_frame_free(&aframe);
  if (acodec) avcodec_free_context(&acodec);
  if (afmt) avformat_close_input(&afmt);
  if (aio) avio_context_free(&aio);
  if (aswr) swr_free(&aswr);
  av_freep(&apcm); av_freep(&aowned);
  memset(&ainput, 0, sizeof(ainput)); apcm_capacity = 0; apcm_frames = 0;
  astream = -1; achannels = asample_rate = adrain = 0;
}
int legacy_audio_open(const uint8_t *bytes, size_t length) {
  uint8_t *iobuf;
  const AVCodec *decoder;
  AVStream *stream;
  AVChannelLayout output_layout;
  int ret;
  legacy_audio_close(); aerror[0] = 0;
  if (!bytes || length < 12 || length > LR2_AUDIO_MAX_INPUT) { audio_error("audio is empty or exceeds the 64 MiB encoded limit"); return 0; }
  aowned = (uint8_t *)av_malloc(length);
  if (!aowned) { audio_error("could not allocate encoded audio copy"); goto fail; }
  memcpy(aowned, bytes, length); ainput.bytes = aowned; ainput.length = length;
  iobuf = (uint8_t *)av_malloc(32768);
  if (!iobuf) { audio_error("could not allocate audio input buffer"); goto fail; }
  aio = avio_alloc_context(iobuf, 32768, 0, &ainput, audio_read, NULL, audio_seek);
  if (!aio) { av_free(iobuf); audio_error("could not create local audio reader"); goto fail; }
  aio->seekable = AVIO_SEEKABLE_NORMAL;
  afmt = avformat_alloc_context();
  if (!afmt) { audio_error("could not allocate audio demuxer"); goto fail; }
  afmt->pb = aio; afmt->flags |= AVFMT_FLAG_CUSTOM_IO;
  afmt->probesize = 8 * 1024 * 1024; afmt->max_analyze_duration = 3 * AV_TIME_BASE;
  ret = avformat_open_input(&afmt, NULL, NULL, NULL);
  if (ret < 0 || avformat_find_stream_info(afmt, NULL) < 0) { audio_error("unsupported or malformed audio container"); goto fail; }
  astream = av_find_best_stream(afmt, AVMEDIA_TYPE_AUDIO, -1, -1, &decoder, 0);
  if (astream < 0 || !decoder) { audio_error("local file has no supported audio stream"); goto fail; }
  stream = afmt->streams[astream]; acodec = avcodec_alloc_context3(decoder);
  if (!acodec || avcodec_parameters_to_context(acodec, stream->codecpar) < 0 || avcodec_open2(acodec, decoder, NULL) < 0) {
    audio_error("audio codec is unavailable or stream is malformed"); goto fail;
  }
  achannels = acodec->ch_layout.nb_channels; asample_rate = acodec->sample_rate;
  if (achannels < 1 || achannels > 2 || asample_rate < 8000 || asample_rate > 96000) {
    audio_error("decoded audio must be mono/stereo at 8–96 kHz"); goto fail;
  }
  av_channel_layout_default(&output_layout, achannels);
  ret = swr_alloc_set_opts2(&aswr, &output_layout, AV_SAMPLE_FMT_FLT, asample_rate,
                            &acodec->ch_layout, acodec->sample_fmt, asample_rate, 0, NULL);
  av_channel_layout_uninit(&output_layout);
  if (ret < 0 || !aswr || swr_init(aswr) < 0) { audio_error("could not initialize bounded float audio conversion"); goto fail; }
  apacket = av_packet_alloc(); aframe = av_frame_alloc();
  if (!apacket || !aframe) { audio_error("could not allocate audio decoder state"); goto fail; }
  return 1;
fail: legacy_audio_close(); return 0;
}
static int append_audio_frame(void) {
  int samples = swr_get_out_samples(aswr, aframe ? aframe->nb_samples : 0);
  size_t wanted = ((size_t)apcm_frames + (size_t)samples) * (size_t)achannels * sizeof(float);
  uint8_t *out[1]; int converted;
  if (samples < 0 || wanted > LR2_AUDIO_MAX_OUTPUT) { audio_error("decoded audio exceeds the 24 MiB PCM limit"); return -1; }
  if (wanted > apcm_capacity) {
    size_t cap = apcm_capacity ? apcm_capacity : 65536;
    float *grown;
    while (cap < wanted) cap = cap > LR2_AUDIO_MAX_OUTPUT / 2 ? LR2_AUDIO_MAX_OUTPUT : cap * 2;
    grown = (float *)av_realloc(apcm, cap);
    if (!grown) { audio_error("could not grow bounded PCM output"); return -1; }
    apcm = grown;
    apcm_capacity = cap;
  }
  out[0] = (uint8_t *)(apcm + (size_t)apcm_frames * (size_t)achannels);
  converted = swr_convert(aswr, out, samples, (const uint8_t **)aframe->extended_data, aframe->nb_samples);
  if (converted < 0) { audio_error("decoded audio sample conversion failed"); return -1; }
  apcm_frames += (uint32_t)converted; return 1;
}
int legacy_audio_decode(void) {
  int ret;
  if (!acodec || !aframe) return -1;
  for (;;) {
    ret = avcodec_receive_frame(acodec, aframe);
    if (ret == 0) { int ok = append_audio_frame(); av_frame_unref(aframe); if (ok < 0) return -1; continue; }
    if (ret == AVERROR_EOF) break;
    if (ret != AVERROR(EAGAIN)) { audio_error("compressed audio frame is malformed"); return -1; }
    if (adrain) break;
    for (;;) {
      ret = av_read_frame(afmt, apacket);
      if (ret < 0) { avcodec_send_packet(acodec, NULL); adrain = 1; break; }
      if (apacket->stream_index == astream) {
        ret = avcodec_send_packet(acodec, apacket); av_packet_unref(apacket);
        if (ret < 0 && ret != AVERROR(EAGAIN)) { audio_error("compressed audio packet is malformed"); return -1; }
        break;
      }
      av_packet_unref(apacket);
    }
  }
  if (!apcm_frames) { audio_error("audio stream decoded no samples"); return -1; }
  return 1;
}
const float *legacy_audio_pcm(void) { return apcm; }
uint32_t legacy_audio_frames(void) { return apcm_frames; }
int legacy_audio_channels(void) { return achannels; }
int legacy_audio_sample_rate(void) { return asample_rate; }
const char *legacy_audio_error(void) { return aerror; }
