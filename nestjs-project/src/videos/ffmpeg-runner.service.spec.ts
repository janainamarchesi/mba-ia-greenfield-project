import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import { createWriteStream, createReadStream } from 'fs';
import { readFile, unlink } from 'fs/promises';
import { FfmpegRunner } from './ffmpeg-runner.service';
import { runBinary } from './ffmpeg-runner.util';

jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('stream/promises', () => ({
  pipeline: jest.fn(async () => undefined),
}));
jest.mock('fs', () => ({
  createReadStream: jest.fn(),
  createWriteStream: jest.fn(),
}));
jest.mock('fs/promises', () => ({
  readFile: jest.fn(async () => Buffer.from('thumb')),
  unlink: jest.fn(async () => undefined),
}));

const mockedSpawn = spawn as jest.MockedFunction<typeof spawn>;

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: jest.Mock;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = jest.fn();
  return child;
}

const storage = {
  getObjectStream: jest.fn(),
  putObjectFromStream: jest.fn(),
} as never;

describe('runBinary', () => {
  beforeEach(() => mockedSpawn.mockReset());

  it('should spawn with an argument array and no shell', async () => {
    const child = fakeChild();
    mockedSpawn.mockReturnValue(child as never);

    const promise = runBinary('ffprobe', ['-v', 'error', 'file.mp4']);
    child.stdout.emit('data', Buffer.from('{"ok":true}'));
    child.emit('close', 0);

    await expect(promise).resolves.toEqual({
      stdout: '{"ok":true}',
      stderr: '',
    });
    const [binary, args, options] = mockedSpawn.mock.calls[0];
    expect(binary).toBe('ffprobe');
    expect(args).toEqual(['-v', 'error', 'file.mp4']);
    expect(options).toMatchObject({ shell: false });
  });

  it('should reject with stderr when the process exits non-zero', async () => {
    const child = fakeChild();
    mockedSpawn.mockReturnValue(child as never);

    const promise = runBinary('ffmpeg', ['-i', 'x']);
    child.stderr.emit('data', Buffer.from('boom'));
    child.emit('close', 1);

    await expect(promise).rejects.toThrow(/exited with code 1: boom/);
  });

  it('should kill the child and reject on timeout', async () => {
    jest.useFakeTimers();
    const child = fakeChild();
    mockedSpawn.mockReturnValue(child as never);

    const promise = runBinary('ffmpeg', ['-i', 'slow'], { timeoutMs: 500 });
    jest.advanceTimersByTime(501);

    await expect(promise).rejects.toThrow(/timed out after 500ms/);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    jest.useRealTimers();
  });

  it('should reject when spawn emits an error', async () => {
    const child = fakeChild();
    mockedSpawn.mockReturnValue(child as never);

    const promise = runBinary('missing-binary', []);
    child.emit('error', new Error('ENOENT'));

    await expect(promise).rejects.toThrow('ENOENT');
  });
});

describe('FfmpegRunner', () => {
  beforeEach(() => {
    mockedSpawn.mockReset();
    (
      storage as unknown as { getObjectStream: jest.Mock }
    ).getObjectStream.mockReset();
    (
      storage as unknown as { putObjectFromStream: jest.Mock }
    ).putObjectFromStream.mockReset();
    (createWriteStream as unknown as jest.Mock).mockReturnValue({});
    (createReadStream as unknown as jest.Mock).mockReturnValue('stream');
    (readFile as unknown as jest.Mock).mockResolvedValue(Buffer.from('thumb'));
    (unlink as unknown as jest.Mock).mockResolvedValue(undefined);
  });

  function childFor(stdout: string): void {
    const child = fakeChild();
    mockedSpawn.mockReturnValue(child as never);
    setTimeout(() => {
      child.stdout.emit('data', Buffer.from(stdout));
      child.emit('close', 0);
    }, 0);
  }

  it('should run ffprobe with the JSON flags and extract duration/dimensions', async () => {
    (
      storage as unknown as { getObjectStream: jest.Mock }
    ).getObjectStream.mockResolvedValue({
      body: { pipe: jest.fn() },
    });
    childFor(
      JSON.stringify({
        format: { duration: '12.5', bit_rate: '800000' },
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            width: 1920,
            height: 1080,
          },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
      }),
    );

    const runner = new FfmpegRunner(storage);
    const result = await runner.probeMetadata('videos/x/source');

    expect(result.durationSeconds).toBe(12.5);
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.metadata.format?.bit_rate).toBe('800000');

    const args = mockedSpawn.mock.calls[0][1] as string[];
    expect(args.slice(0, 6)).toEqual([
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
    ]);
    expect(args[6]).toContain('tmp');
  });

  it('should run ffmpeg with the thumbnail argument shape', async () => {
    (
      storage as unknown as { getObjectStream: jest.Mock }
    ).getObjectStream.mockResolvedValue({
      body: { pipe: jest.fn() },
    });
    childFor('');

    const runner = new FfmpegRunner(storage);
    await runner.generateThumbnail('videos/x/source', 'videos/x/thumb.jpg');

    const args = mockedSpawn.mock.calls[0][1] as string[];
    expect(args).toEqual(
      expect.arrayContaining([
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-frames:v',
        '1',
        '-vf',
        'thumbnail,scale=320:-2',
        '-q:v',
        '2',
      ]),
    );
    expect(
      (storage as unknown as { putObjectFromStream: jest.Mock })
        .putObjectFromStream,
    ).toHaveBeenCalledWith(
      'videos/x/thumb.jpg',
      'stream',
      'image/jpeg',
      expect.any(Number),
    );
  });
});
