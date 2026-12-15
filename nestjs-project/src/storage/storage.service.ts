import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'stream';
import storageConfig from '../config/storage.config';
import { S3_CLIENT, S3_SIGNER_CLIENT } from './s3-client.provider';

export interface UploadPartUrl {
  partNumber: number;
  url: string;
}

export interface GetUrlOptions {
  disposition?: string;
}

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    @Inject(S3_CLIENT)
    private readonly client: S3Client,
    @Inject(S3_SIGNER_CLIENT)
    private readonly signer: S3Client,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  /**
   * Creates the bucket when it does not exist yet. There is no `minio-init`
   * container — the API owns bucket provisioning (per videos/TD-02).
   */
  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.config.bucket }),
      );
      return;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        .$metadata?.httpStatusCode;
      if (status !== 404 && status !== 403) {
        throw error;
      }
      await this.client.send(
        new CreateBucketCommand({ Bucket: this.config.bucket }),
      );
      this.logger.log(`created storage bucket "${this.config.bucket}"`);
    }
  }

  async createMultipartUpload(key: string, contentType: string) {
    return this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
  }

  /**
   * Signs a single UploadPart. `expiresIn` is aligned to the upload session's
   * `expires_at` — a 10 GB upload legitimately runs for hours, so a 15-minute
   * TTL would expire mid-flight (per videos/TD-01 revision).
   */
  async signUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn: number,
  ): Promise<UploadPartUrl> {
    const url = await getSignedUrl(
      this.signer,
      new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn },
    );
    return { partNumber, url };
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /**
   * Removes an object from the bucket. Used to discard a multipart object whose
   * stored size does not match the declared size. Delete is idempotent: a
   * missing key resolves without error.
   */
  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
  }

  /** Returns the stored object size in bytes. */
  async headObject(key: string): Promise<number> {
    const result = await this.client.send(
      new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
    return Number(result.ContentLength ?? 0);
  }

  /** Reads a byte range of the object; used by the worker and by tests. */
  async getObjectStream(
    key: string,
    range?: string,
  ): Promise<{ body: Readable; contentLength?: number }> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ...(range !== undefined && { Range: range }),
      }),
    );
    if (!result.Body) {
      throw new Error(`object "${key}" has no body`);
    }
    return {
      body: result.Body as Readable,
      contentLength: result.ContentLength,
    };
  }

  /**
   * Issues a presigned GET URL. When `disposition` is provided it is embedded
   * as a signed `response-content-disposition` query parameter, so downloading
   * the URL returns `Content-Disposition: attachment` (per videos/TD-08).
   */
  async signGetUrl(
    key: string,
    expiresIn: number,
    options: GetUrlOptions = {},
  ): Promise<string> {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ...(options.disposition !== undefined && {
          ResponseContentDisposition: options.disposition,
        }),
      }),
      { expiresIn },
    );
  }

  /**
   * Writes an object from a readable stream (used by the worker).
   * `contentLength` is required: the SDK cannot infer the length of a stream
   * for the checksum middleware, and without it the request fails with an
   * invalid `x-amz-decoded-content-length` header.
   */
  async putObjectFromStream(
    key: string,
    body: Readable,
    contentType: string,
    contentLength: number,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
    );
  }
}
