import { Test } from '@nestjs/testing';
import * as childProcess from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import videoConfig from '../config/video.config';
import {
  calculateThumbnailOffset,
  MediaProcessorService,
} from './media-processor.service';

jest.mock('node:child_process', () => ({
  execFile: jest.fn(),
}));

jest.mock('node:fs/promises', () => ({
  readFile: jest.fn(),
  unlink: jest.fn(),
}));

const mockedExecFile = childProcess.execFile as unknown as jest.Mock;
const mockedReadFile = fsPromises.readFile as unknown as jest.Mock;
const mockedUnlink = fsPromises.unlink as unknown as jest.Mock;

describe('MediaProcessorService (unit)', () => {
  let service: MediaProcessorService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockedUnlink.mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MediaProcessorService,
        {
          provide: videoConfig.KEY,
          useValue: {
            maxFileSizeBytes: 10737418240,
            partSizeBytes: 16777216,
            ffmpegTimeoutMs: 60000,
          },
        },
      ],
    }).compile();

    service = moduleRef.get(MediaProcessorService);
  });

  describe('calculateThumbnailOffset', () => {
    it('returns 0 for non-positive or non-finite durations', () => {
      expect(calculateThumbnailOffset(0)).toBe(0);
      expect(calculateThumbnailOffset(-5)).toBe(0);
      expect(calculateThumbnailOffset(Number.NaN)).toBe(0);
    });

    it('returns 10% for short videos under 50s', () => {
      expect(calculateThumbnailOffset(0.8)).toBeCloseTo(0.08);
      expect(calculateThumbnailOffset(10)).toBeCloseTo(1);
    });

    it('caps offset at 5 seconds for long videos', () => {
      expect(calculateThumbnailOffset(120)).toBe(5);
    });
  });

  describe('probeVideo', () => {
    it('parses valid ffprobe JSON output', async () => {
      const payload = JSON.stringify({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            width: 1920,
            height: 1080,
            r_frame_rate: '30/1',
          },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
        format: {
          format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
          duration: '42.5',
          bit_rate: '2500000',
        },
      });
      mockedExecFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (
            err: Error | null,
            res?: { stdout: string; stderr: string },
          ) => void,
        ) => {
          cb(null, { stdout: payload, stderr: '' });
        },
      );

      const result = await service.probeVideo('http://minio:9000/signed');

      expect(result).toEqual({
        durationSeconds: 42.5,
        width: 1920,
        height: 1080,
        codec: 'h264',
        bitrate: 2500000,
        metadata: {
          formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
          audioCodec: 'aac',
          frameRate: '30/1',
          streamsCount: 2,
        },
      });
    });

    it('throws when no video stream is present', async () => {
      mockedExecFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (
            err: Error | null,
            res?: { stdout: string; stderr: string },
          ) => void,
        ) => {
          cb(null, {
            stdout: JSON.stringify({
              streams: [{ codec_type: 'audio', codec_name: 'aac' }],
              format: { duration: '10' },
            }),
            stderr: '',
          });
        },
      );

      await expect(
        service.probeVideo('http://minio:9000/audio-only'),
      ).rejects.toThrow('no video stream');
    });

    it('throws when ffprobe returns invalid JSON', async () => {
      mockedExecFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (
            err: Error | null,
            res?: { stdout: string; stderr: string },
          ) => void,
        ) => {
          cb(null, { stdout: 'not json', stderr: '' });
        },
      );

      await expect(
        service.probeVideo('http://minio:9000/broken'),
      ).rejects.toThrow('invalid JSON');
    });
  });

  describe('generateThumbnail', () => {
    it('executes ffmpeg, reads JPEG buffer, and cleans up temp file', async () => {
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
      mockedExecFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (
            err: Error | null,
            res?: { stdout: string; stderr: string },
          ) => void,
        ) => {
          cb(null, { stdout: '', stderr: '' });
        },
      );
      mockedReadFile.mockResolvedValue(fakeJpeg);

      const buf = await service.generateThumbnail('http://minio:9000/v', 100);

      expect(buf).toEqual(fakeJpeg);
      expect(mockedExecFile).toHaveBeenCalledWith(
        'ffmpeg',
        expect.arrayContaining(['-ss', '5.000', '-frames:v', '1']),
        expect.objectContaining({ timeout: 60000 }),
        expect.any(Function),
      );
      expect(mockedUnlink).toHaveBeenCalledTimes(1);
    });

    it('still cleans up temp file when ffmpeg fails', async () => {
      mockedExecFile.mockImplementation(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (
            err: Error | null,
            res?: { stdout: string; stderr: string },
          ) => void,
        ) => {
          cb(new Error('ffmpeg exited 1'));
        },
      );

      await expect(
        service.generateThumbnail('http://minio:9000/bad', 10),
      ).rejects.toThrow('ffmpeg exited 1');

      expect(mockedUnlink).toHaveBeenCalledTimes(1);
    });
  });
});
