import type { Job } from 'bullmq';
import { VideoStatus } from './entities/video.entity';
import type { FfmpegRunner } from './ffmpeg-runner.service';
import { VideoProcessingProcessor } from './video-processing.processor';

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    data: {
      videoId: 'video-1',
      publicId: 'abcdefghijk',
      objectKey: 'videos/abcdefghijk/source',
    },
    attemptsMade: 0,
    opts: { attempts: 3 },
    ...overrides,
  } as unknown as Job;
}

describe('VideoProcessingProcessor', () => {
  let update: jest.Mock;
  let ffmpeg: FfmpegRunner;
  let processor: VideoProcessingProcessor;

  beforeEach(() => {
    update = jest.fn().mockResolvedValue({});
    ffmpeg = {
      probeMetadata: jest.fn(),
      generateThumbnail: jest.fn(),
    } as unknown as FfmpegRunner;
    processor = new VideoProcessingProcessor({ update } as never, ffmpeg);
  });

  it('should persist metadata and mark the video ready', async () => {
    (ffmpeg.probeMetadata as jest.Mock).mockResolvedValue({
      durationSeconds: 12.7,
      width: 1280,
      height: 720,
      metadata: { format: { bit_rate: '900000' } },
    });
    (ffmpeg.generateThumbnail as jest.Mock).mockResolvedValue(undefined);

    await processor.process(makeJob());

    expect(ffmpeg.generateThumbnail).toHaveBeenCalledWith(
      'videos/abcdefghijk/source',
      'videos/abcdefghijk/thumb.jpg',
    );
    const [criteria, patch] = update.mock.calls[0];
    expect(criteria).toEqual({ id: 'video-1' });
    expect(patch).toMatchObject({
      duration_seconds: 13,
      width: 1280,
      height: 720,
      thumbnail_key: 'videos/abcdefghijk/thumb.jpg',
      status: VideoStatus.READY,
      processing_error: null,
    });
  });

  it('should be idempotent across repeated runs of the same job', async () => {
    (ffmpeg.probeMetadata as jest.Mock).mockResolvedValue({
      durationSeconds: 10,
      width: 640,
      height: 360,
      metadata: {},
    });
    (ffmpeg.generateThumbnail as jest.Mock).mockResolvedValue(undefined);

    await processor.process(makeJob());
    await processor.process(makeJob());

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0][1]).toEqual(update.mock.calls[1][1]);
  });

  it('should record processing_error only on the final attempt', async () => {
    (ffmpeg.probeMetadata as jest.Mock).mockRejectedValue(
      new Error('ffprobe exploded'),
    );

    await expect(
      processor.process(makeJob({ attemptsMade: 1, opts: { attempts: 3 } })),
    ).rejects.toThrow('ffprobe exploded');

    // attempt 2 of 3 — not final, no failure patch
    expect(update).not.toHaveBeenCalled();
  });

  it('should mark the video failed when the last attempt fails', async () => {
    (ffmpeg.probeMetadata as jest.Mock).mockRejectedValue(
      new Error('ffprobe exploded'),
    );

    await expect(
      processor.process(makeJob({ attemptsMade: 2, opts: { attempts: 3 } })),
    ).rejects.toThrow('ffprobe exploded');

    expect(update).toHaveBeenCalledWith(
      { id: 'video-1' },
      { status: VideoStatus.FAILED, processing_error: 'ffprobe exploded' },
    );
  });
});
