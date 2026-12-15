import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import { S3_CLIENT, S3_SIGNER_CLIENT } from './s3-client.provider';
import { StorageService } from './storage.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

const mockedGetSignedUrl = getSignedUrl as jest.MockedFunction<
  typeof getSignedUrl
>;

function fakeClient() {
  return {
    send: jest.fn().mockResolvedValue({}),
  };
}

describe('StorageService', () => {
  let service: StorageService;
  let client: ReturnType<typeof fakeClient>;
  let signer: ReturnType<typeof fakeClient>;

  beforeEach(async () => {
    client = fakeClient();
    signer = fakeClient();
    mockedGetSignedUrl.mockReset();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig],
        }),
      ],
      providers: [
        StorageService,
        { provide: S3_CLIENT, useValue: client },
        { provide: S3_SIGNER_CLIENT, useValue: signer },
      ],
    }).compile();

    service = moduleRef.get(StorageService);
  });

  it('should sign an upload part with the requested TTL', async () => {
    mockedGetSignedUrl.mockResolvedValue('https://signed/part');

    const result = await service.signUploadPart('k', 'upload-1', 3, 86400);

    expect(result).toEqual({ partNumber: 3, url: 'https://signed/part' });
    expect(mockedGetSignedUrl).toHaveBeenCalledTimes(1);
    const [, , options] = mockedGetSignedUrl.mock.calls[0];
    expect(options).toEqual({ expiresIn: 86400 });
  });

  it('should embed response-content-disposition when signing a download URL', async () => {
    mockedGetSignedUrl.mockResolvedValue('https://signed/download');

    await service.signGetUrl('k', 3600, {
      disposition: 'attachment; filename="v.mp4"',
    });

    const [, command, options] = mockedGetSignedUrl.mock.calls[0];
    expect(options).toEqual({ expiresIn: 3600 });
    const input = (command as unknown as { input: Record<string, unknown> })
      .input;
    expect(input.ResponseContentDisposition).toBe(
      'attachment; filename="v.mp4"',
    );
  });

  it('should omit response-content-disposition when not asked for', async () => {
    mockedGetSignedUrl.mockResolvedValue('https://signed/stream');

    await service.signGetUrl('k', 3600);

    const [, command] = mockedGetSignedUrl.mock.calls[0];
    const input = (command as unknown as { input: Record<string, unknown> })
      .input;
    expect(input).not.toHaveProperty('ResponseContentDisposition');
  });

  it('should map HeadObject ContentLength to a number', async () => {
    client.send.mockResolvedValue({ ContentLength: 12345 });

    await expect(service.headObject('k')).resolves.toBe(12345);
  });

  it('should delete an object by key', async () => {
    client.send.mockResolvedValue({});

    await service.deleteObject('videos/abc/source');

    const command = client.send.mock.calls[0][0];
    expect(command).toBeInstanceOf(DeleteObjectCommand);
    expect((command as DeleteObjectCommand).input).toEqual({
      Bucket: storageConfig().bucket,
      Key: 'videos/abc/source',
    });
  });

  it('should pass the Range header through on getObjectStream', async () => {
    const body = { pipe: jest.fn() };
    client.send.mockResolvedValue({ Body: body, ContentLength: 100 });

    const result = await service.getObjectStream('k', 'bytes=0-99');

    expect(result.body).toBe(body);
    const command = client.send.mock.calls[0][0] as unknown as {
      input: Record<string, unknown>;
    };
    expect(command.input.Range).toBe('bytes=0-99');
  });

  it('should throw when getObjectStream receives no body', async () => {
    client.send.mockResolvedValue({});

    await expect(service.getObjectStream('k')).rejects.toThrow(/has no body/);
  });

  it('should create the bucket when HeadBucket reports 404', async () => {
    client.send
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } })
      .mockResolvedValueOnce({});

    await service.ensureBucket();

    expect(client.send).toHaveBeenCalledTimes(2);
  });

  it('should not create the bucket when HeadBucket succeeds', async () => {
    client.send.mockResolvedValue({});

    await service.ensureBucket();

    expect(client.send).toHaveBeenCalledTimes(1);
  });

  it('should rethrow a HeadBucket error that is not 404/403', async () => {
    client.send.mockRejectedValue({ $metadata: { httpStatusCode: 500 } });

    await expect(service.ensureBucket()).rejects.toEqual({
      $metadata: { httpStatusCode: 500 },
    });
    expect(client.send).toHaveBeenCalledTimes(1);
  });
});
