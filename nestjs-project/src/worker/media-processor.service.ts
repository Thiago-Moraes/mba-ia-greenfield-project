import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import videoConfig from '../config/video.config';
import type { VideoProbeResult } from '../videos/videos.types';

const execFileAsync = promisify(execFile);
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  bit_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    bit_rate?: string;
    size?: string;
  };
}

export function calculateThumbnailOffset(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 0;
  }
  return Math.min(5, durationSeconds * 0.1);
}

@Injectable()
export class MediaProcessorService {
  constructor(
    @Inject(videoConfig.KEY)
    private readonly vidConfig: ConfigType<typeof videoConfig>,
  ) {}

  async probeVideo(inputUrl: string): Promise<VideoProbeResult> {
    const args = [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputUrl,
    ];

    const { stdout } = await execFileAsync('ffprobe', args, {
      timeout: this.vidConfig.ffmpegTimeoutMs,
      maxBuffer: MAX_BUFFER_BYTES,
    });

    let parsed: FfprobeOutput;
    try {
      parsed = JSON.parse(stdout) as FfprobeOutput;
    } catch {
      throw new Error('ffprobe returned invalid JSON output');
    }

    const streams = parsed.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    if (!videoStream) {
      throw new Error('Input media contains no video stream');
    }

    const audioStream = streams.find((s) => s.codec_type === 'audio');
    const rawDuration = parsed.format?.duration;
    const durationSeconds = rawDuration ? Number.parseFloat(rawDuration) : 0;
    const rawBitrate = parsed.format?.bit_rate ?? videoStream.bit_rate;
    const bitrate = rawBitrate ? Number.parseInt(rawBitrate, 10) : null;

    return {
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
      width: typeof videoStream.width === 'number' ? videoStream.width : null,
      height:
        typeof videoStream.height === 'number' ? videoStream.height : null,
      codec: videoStream.codec_name ?? null,
      bitrate: bitrate !== null && Number.isFinite(bitrate) ? bitrate : null,
      metadata: {
        formatName: parsed.format?.format_name ?? null,
        audioCodec: audioStream?.codec_name ?? null,
        frameRate: videoStream.r_frame_rate ?? null,
        streamsCount: streams.length,
      },
    };
  }

  async generateThumbnail(
    inputUrl: string,
    durationSeconds: number,
  ): Promise<Buffer> {
    const offset = calculateThumbnailOffset(durationSeconds);
    const tmpPath = join(tmpdir(), `streamtube-thumb-${randomUUID()}.jpg`);

    const args = [
      '-y',
      '-ss',
      offset.toFixed(3),
      '-i',
      inputUrl,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      tmpPath,
    ];

    try {
      await execFileAsync('ffmpeg', args, {
        timeout: this.vidConfig.ffmpegTimeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
      });

      return await readFile(tmpPath);
    } finally {
      await unlink(tmpPath).catch(() => undefined);
    }
  }
}
