#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/error.h>
#include <libavutil/imgutils.h>
#include <libavutil/mem.h>
#include <libavutil/pixfmt.h>
#include <libavutil/rational.h>
#include <libswscale/swscale.h>

#define LR2_AV_MAX_BYTES (64u * 1024u * 1024u)
#define LR2_AV_MAX_DIM 4096
#define LR2_AV_MAX_PIXELS (4u * 1024u * 1024u)

typedef struct {
  uint8_t *bytes;
  size_t length;
  size_t position;
} MemoryInput;

static AVFormatContext *format_context;
static AVIOContext *io_context;
static AVCodecContext *codec_context;
static AVPacket *packet;
static AVFrame *frame;
static struct SwsContext *scale_context;
static MemoryInput input;
static uint8_t *owned_input;
static uint8_t *rgba;
static int stream_index = -1;
static int frame_width;
static int frame_height;
static double duration_seconds;
static double frame_rate;
static double frame_time;
static int drain_sent;
static char last_error[256];

static void set_error(const char *text) {
  if (!text) text = "legacy media decode failed";
  strncpy(last_error, text, sizeof(last_error) - 1);
  last_error[sizeof(last_error) - 1] = '\0';
}

static int read_memory(void *opaque, uint8_t *buffer, int size) {
  MemoryInput *source = (MemoryInput *)opaque;
  size_t count;
  if (!source || size <= 0 || source->position >= source->length) return AVERROR_EOF;
  count = source->length - source->position;
  if (count > (size_t)size) count = (size_t)size;
  memcpy(buffer, source->bytes + source->position, count);
  source->position += count;
  return (int)count;
}

static int64_t seek_memory(void *opaque, int64_t offset, int whence) {
  MemoryInput *source = (MemoryInput *)opaque;
  int64_t base, target;
  if (!source) return AVERROR(EINVAL);
  if (whence & AVSEEK_SIZE) return (int64_t)source->length;
  whence &= ~AVSEEK_FORCE;
  if (whence == SEEK_SET) base = 0;
  else if (whence == SEEK_CUR) base = (int64_t)source->position;
  else if (whence == SEEK_END) base = (int64_t)source->length;
  else return AVERROR(EINVAL);
  target = base + offset;
  if (target < 0 || (uint64_t)target > source->length) return AVERROR(EINVAL);
  source->position = (size_t)target;
  return target;
}

void legacy_av_close(void) {
  if (packet) av_packet_free(&packet);
  if (frame) av_frame_free(&frame);
  if (codec_context) avcodec_free_context(&codec_context);
  if (format_context) avformat_close_input(&format_context);
  if (io_context) avio_context_free(&io_context);
  if (scale_context) sws_freeContext(scale_context);
  av_freep(&rgba);
  av_freep(&owned_input);
  stream_index = -1;
  frame_width = frame_height = 0;
  duration_seconds = frame_rate = frame_time = 0;
  drain_sent = 0;
  memset(&input, 0, sizeof(input));
}

int legacy_av_open(const uint8_t *bytes, size_t length) {
  uint8_t *io_buffer;
  const AVCodec *decoder;
  AVStream *stream;
  AVRational rate;
  int result;
  legacy_av_close();
  last_error[0] = '\0';
  if (!bytes || length == 0 || length > LR2_AV_MAX_BYTES) {
    set_error("encoded media exceeds the 64 MiB limit or is empty");
    return 0;
  }
  owned_input = (uint8_t *)av_malloc(length);
  if (!owned_input) { set_error("could not allocate bounded encoded media copy"); goto fail; }
  memcpy(owned_input, bytes, length);
  input.bytes = owned_input;
  input.length = length;
  io_buffer = (uint8_t *)av_malloc(32768);
  if (!io_buffer) { set_error("could not allocate media input buffer"); goto fail; }
  io_context = avio_alloc_context(io_buffer, 32768, 0, &input, read_memory, NULL, seek_memory);
  if (!io_context) { av_free(io_buffer); set_error("could not create local media reader"); goto fail; }
  io_context->seekable = AVIO_SEEKABLE_NORMAL;
  format_context = avformat_alloc_context();
  if (!format_context) { set_error("could not allocate media demuxer"); goto fail; }
  format_context->pb = io_context;
  format_context->flags |= AVFMT_FLAG_CUSTOM_IO;
  format_context->probesize = 8 * 1024 * 1024;
  format_context->max_analyze_duration = 3 * AV_TIME_BASE;
  {
    const AVInputFormat *input_format = NULL;
    if (length >= 4 && bytes[0] == 0 && bytes[1] == 0 && bytes[2] == 1 && bytes[3] == 0xba)
      // The MPEG Program Stream demuxer is configured as mpegps but FFmpeg
      // exposes its public input-format name as "mpeg". Force the container
      // demuxer for pack headers; stream analysis is tested separately.
      input_format = av_find_input_format("mpeg");
    result = avformat_open_input(&format_context, NULL, input_format, NULL);
  }
  if (result < 0) { set_error("unsupported or malformed local media container"); goto fail; }
  result = avformat_find_stream_info(format_context, NULL);
  if (result < 0) { set_error("local media stream metadata is invalid"); goto fail; }
  stream_index = av_find_best_stream(format_context, AVMEDIA_TYPE_VIDEO, -1, -1, &decoder, 0);
  if (stream_index < 0 || !decoder) {
    if (format_context->nb_streams > 0) {
      AVCodecParameters *p = format_context->streams[0]->codecpar;
      snprintf(last_error, sizeof(last_error), "local file has no supported video stream (stream type %d, codec %d)", p->codec_type, p->codec_id);
    } else set_error("local file has no supported video stream");
    goto fail;
  }
  stream = format_context->streams[stream_index];
  codec_context = avcodec_alloc_context3(decoder);
  if (!codec_context) { set_error("could not allocate video decoder"); goto fail; }
  result = avcodec_parameters_to_context(codec_context, stream->codecpar);
  if (result < 0 || avcodec_open2(codec_context, decoder, NULL) < 0) {
    set_error("video codec is unavailable or its stream is malformed"); goto fail;
  }
  if (codec_context->width < 1 || codec_context->height < 1 ||
      codec_context->width > LR2_AV_MAX_DIM || codec_context->height > LR2_AV_MAX_DIM ||
      (uint64_t)codec_context->width * (uint64_t)codec_context->height > LR2_AV_MAX_PIXELS) {
    set_error("decoded dimensions exceed the 4096 by 4096 and 4 Mi-pixel limits"); goto fail;
  }
  packet = av_packet_alloc();
  frame = av_frame_alloc();
  if (!packet || !frame) { set_error("could not allocate video frame state"); goto fail; }
  frame_width = codec_context->width;
  frame_height = codec_context->height;
  rgba = (uint8_t *)av_malloc((size_t)frame_width * (size_t)frame_height * 4u);
  if (!rgba) { set_error("could not allocate RGBA output frame"); goto fail; }
  duration_seconds = stream->duration != AV_NOPTS_VALUE ? stream->duration * av_q2d(stream->time_base) :
    (format_context->duration != AV_NOPTS_VALUE ? (double)format_context->duration / AV_TIME_BASE : 0.0);
  rate = av_guess_frame_rate(format_context, stream, NULL);
  frame_rate = rate.num > 0 && rate.den > 0 ? av_q2d(rate) : 30.0;
  return 1;
fail:
  legacy_av_close();
  return 0;
}

int legacy_av_next(void) {
  int result;
  if (!codec_context || !frame) return 0;
  for (;;) {
    result = avcodec_receive_frame(codec_context, frame);
    if (result == 0) {
      if (frame->width != frame_width || frame->height != frame_height ||
          (uint64_t)frame->width * (uint64_t)frame->height > LR2_AV_MAX_PIXELS) {
        set_error("video frame dimensions changed beyond configured limits");
        return -1;
      }
      scale_context = sws_getCachedContext(scale_context, frame_width, frame_height,
        (enum AVPixelFormat)frame->format, frame_width, frame_height, AV_PIX_FMT_RGBA,
        SWS_BILINEAR, NULL, NULL, NULL);
      if (!scale_context) { set_error("could not create RGBA frame converter"); return -1; }
      {
        uint8_t *planes[4] = { rgba, NULL, NULL, NULL };
        int strides[4] = { frame_width * 4, 0, 0, 0 };
        if (sws_scale(scale_context, (const uint8_t * const *)frame->data, frame->linesize,
            0, frame_height, planes, strides) <= 0) {
          set_error("could not convert decoded video frame"); return -1;
        }
      }
      if (frame->best_effort_timestamp != AV_NOPTS_VALUE)
        frame_time = frame->best_effort_timestamp * av_q2d(format_context->streams[stream_index]->time_base);
      else frame_time += frame_rate > 0 ? 1.0 / frame_rate : 1.0 / 30.0;
      av_frame_unref(frame);
      return 1;
    }
    if (result == AVERROR_EOF) return 0;
    if (result != AVERROR(EAGAIN)) { set_error("video decoder rejected a frame"); return -1; }
    if (drain_sent) return 0;
    for (;;) {
      result = av_read_frame(format_context, packet);
      if (result < 0) {
        avcodec_send_packet(codec_context, NULL);
        drain_sent = 1;
        break;
      }
      if (packet->stream_index == stream_index) {
        result = avcodec_send_packet(codec_context, packet);
        av_packet_unref(packet);
        if (result < 0 && result != AVERROR(EAGAIN)) { set_error("video packet is malformed"); return -1; }
        break;
      }
      av_packet_unref(packet);
    }
  }
}

int legacy_av_seek(double seconds) {
  AVStream *stream;
  int64_t timestamp;
  if (!format_context || stream_index < 0 || seconds < 0) return 0;
  stream = format_context->streams[stream_index];
  timestamp = (int64_t)(seconds / av_q2d(stream->time_base));
  if (avformat_seek_file(format_context, stream_index, INT64_MIN, timestamp, INT64_MAX, AVSEEK_FLAG_BACKWARD) < 0) {
    set_error("local video seek failed"); return 0;
  }
  avformat_flush(format_context);
  avcodec_flush_buffers(codec_context);
  io_context->eof_reached = 0;
  io_context->error = 0;
  av_packet_unref(packet);
  av_frame_unref(frame);
  drain_sent = 0;
  frame_time = seconds;
  return 1;
}

int legacy_av_width(void) { return frame_width; }
int legacy_av_height(void) { return frame_height; }
double legacy_av_duration(void) { return duration_seconds; }
double legacy_av_framerate(void) { return frame_rate; }
double legacy_av_time(void) { return frame_time; }
const uint8_t *legacy_av_frame_ptr(void) { return rgba; }
const char *legacy_av_error(void) { return last_error; }
