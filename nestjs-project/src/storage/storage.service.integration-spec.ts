import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { S3_SIGNER_CLIENT, createSignedUrlClient } from './s3-client.provider';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let service: StorageService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    })
      // Signed URLs are built with the browser-facing endpoint (TD-02's
      // two-endpoint split), which is unreachable from inside the API
      // container. Override the signer with one bound to the internal
      // endpoint so the tests exercise real signatures end-to-end.
      .overrideProvider(S3_SIGNER_CLIENT)
      .useFactory({
        factory: () => {
          // The runtime signer targets the browser-facing endpoint. Build an
          // equivalent signer bound to the internal endpoint instead, so the
          // signature covers the host the test actually connects to.
          const cfg = storageConfig();
          return createSignedUrlClient({
            ...cfg,
            publicEndpoint: cfg.endpoint,
          });
        },
      })
      .compile();

    service = moduleRef.get(StorageService);
    await service.ensureBucket();
  });

  it('should produce an object whose HeadObject size equals the bytes sent', async () => {
    const key = `it/${randomBytes(6).toString('hex')}/multipart.bin`;
    const payload = randomBytes(1024 * 1024);

    const created = await service.createMultipartUpload(
      key,
      'application/octet-stream',
    );
    const uploadId = created.UploadId as string;
    expect(uploadId).toBeDefined();

    const { partNumber, url } = await service.signUploadPart(
      key,
      uploadId,
      1,
      3600,
    );

    // Signed URLs are built with the browser-facing endpoint (per TD-02's
    // two-endpoint split), which is unreachable from inside the API container.
    // Rewrite the host to the internal endpoint so the test exercises the real
    // signed query string against the same MinIO instance.
    const internalUrl = url;

    const put = await fetch(internalUrl, { method: 'PUT', body: payload });
    expect(put.ok).toBe(true);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();

    await service.completeMultipartUpload(key, uploadId, [
      { PartNumber: partNumber, ETag: etag as string },
    ]);

    await expect(service.headObject(key)).resolves.toBe(payload.length);
  });

  it('should delete an object and make it absent to HeadObject', async () => {
    const key = `it/${randomBytes(6).toString('hex')}/delete.bin`;
    const payload = randomBytes(128);
    await service.putObjectFromStream(
      key,
      Readable.from(payload),
      'application/octet-stream',
      payload.length,
    );

    await service.deleteObject(key);

    await expect(service.headObject(key)).rejects.toThrow();
    // Delete is idempotent: deleting an absent key resolves.
    await expect(service.deleteObject(key)).resolves.toBeUndefined();
  });

  it('should return exactly the requested byte range', async () => {
    const key = `it/${randomBytes(6).toString('hex')}/range.bin`;
    const payload = randomBytes(256);

    await service.putObjectFromStream(
      key,
      Readable.from(payload),
      'application/octet-stream',
      payload.length,
    );

    const { body } = await service.getObjectStream(key, 'bytes=0-99');
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(chunk as Buffer);
    }

    expect(Buffer.concat(chunks).length).toBe(100);
  });

  it('should honour response-content-disposition on a signed download URL', async () => {
    const key = `it/${randomBytes(6).toString('hex')}/download.bin`;
    const content = Buffer.from('hello');
    await service.putObjectFromStream(
      key,
      Readable.from(content),
      'text/plain',
      content.length,
    );

    const url = await service.signGetUrl(key, 3600, {
      disposition: 'attachment; filename="hello.txt"',
    });
    const response = await fetch(url);

    expect(response.ok).toBe(true);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(await response.text()).toBe('hello');
  });
});
