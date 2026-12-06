import { randomUUID } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { readFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { Injectable } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { runBinary } from './ffmpeg-runner.util';

export interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  bit_rate?: string;
}

export interface ProbeResult {
  format?: {
    duration?: string;
    bit_rate?: string;
    format_name?: string;
    [k: string]: unknown;
  };
  streams?: ProbeStream[];
  [k: string]: unknown;
}

export interface VideoMetadata {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  metadata: ProbeResult;
}

const FFPROBE_TIMEOUT_MS = 120_000;
const FFMPEG_TIMEOUT_MS = 300_000;
const THUMBNAIL_SEEK_SECONDS = 1;

@Injectable()
export class FfmpegRunner {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  private readonly maxConcurrency: number;

  constructor(private readonly storage: StorageService) {
    const configured = Number(process.env.FFMPEG_MAX_CONCURRENCY ?? '2');
    this.maxConcurrency =
      Number.isFinite(configured) && configured > 0 ? configured : 2;
  }

  /**
   * Reads the source object from storage, runs ffprobe and extracts the
   * duration and video-stream dimensions alongside the raw probe output.
   */
  async probeMetadata(key: string): Promise<VideoMetadata> {
    return this.withSlot(async () => {
      const local = await this.download(key);
      try {
        const { stdout } = await runBinary(
          'ffprobe',
          [
            '-v',
            'error',
            '-print_format',
            'json',
            '-show_format',
            '-show_streams',
            local,
          ],
          { timeoutMs: FFPROBE_TIMEOUT_MS },
        );
        const probe = JSON.parse(stdout) as ProbeResult;
        const videoStream = probe.streams?.find(
          (s) => s.codec_type === 'video',
        );
        const duration = probe.format?.duration
          ? Number(probe.format.duration)
          : null;
        return {
          durationSeconds: Number.isFinite(duration) ? duration : null,
          width: videoStream?.width ?? null,
          height: videoStream?.height ?? null,
          metadata: probe,
        };
      } finally {
        await unlink(local).catch(() => undefined);
      }
    });
  }

  /**
   * Generates a JPEG thumbnail from a frame and uploads it under `thumbKey`.
   */
  async generateThumbnail(key: string, thumbKey: string): Promise<void> {
    await this.withSlot(async () => {
      const local = await this.download(key);
      const thumbPath = join(tmpdir(), `${randomUUID()}.jpg`);
      try {
        await runBinary(
          'ffmpeg',
          [
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-ss',
            String(THUMBNAIL_SEEK_SECONDS),
            '-i',
            local,
            '-frames:v',
            '1',
            '-vf',
            'thumbnail,scale=320:-2',
            '-q:v',
            '2',
            thumbPath,
          ],
          { timeoutMs: FFMPEG_TIMEOUT_MS },
        );
        await this.storage.putObjectFromStream(
          thumbKey,
          createReadStream(thumbPath),
          'image/jpeg',
          (await readFile(thumbPath)).length,
        );
      } finally {
        await unlink(local).catch(() => undefined);
        await unlink(thumbPath).catch(() => undefined);
      }
    });
  }

  private async download(key: string): Promise<string> {
    const local = join(tmpdir(), `${randomUUID()}.src`);
    const { body } = await this.storage.getObjectStream(key);
    await pipeline(body, createWriteStream(local));
    return local;
  }

  /** Bounds concurrent FFmpeg invocations to the configured slot count. */
  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}
