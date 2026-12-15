---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T07:45:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T07:45:00-03:00"
  "bullmq":
    version: "^6.7.12"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-06T07:45:00-03:00"
  "@nestjs/bullmq":
    version: "^12.0.2"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-06T07:45:00-03:00"
  "ioredis":
    version: "^5.11.1"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-06T07:45:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-videos.md: "2026-12-06T08:20:59-03:00"
---

# Library References — Phase 03 (videos)

Distilled docs for the libraries decided by `videos/TD-01..TD-09`. Focus: presigned multipart upload against an S3-compatible endpoint (MinIO in dev/test), the BullMQ worker topology, and the Redis connection constraints.

## @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner (v3.1185.x)

### Client against MinIO / any S3-compatible endpoint

`forcePathStyle: true` puts the bucket in the path (`/bucket/key`) instead of the host — required for MinIO. `endpoint` overrides the default AWS resolution.

```ts
new S3Client({
  endpoint: "http://localhost:9000",   // browser-reachable; internal is minio:9000
  forcePathStyle: true,
  region: "us-east-1",
  credentials: { accessKeyId, secretAccessKey },
});
```

- `endpoint` was `s3ForcePathStyle` in v2; renamed to `forcePathStyle` in v3.
- The endpoint baked into a **presigned URL** is part of the signature — a URL signed for `minio:9000` is not valid for `localhost:9000`. This is why TD-02 requires the public/internal endpoint split.

### Multipart lifecycle

1. `CreateMultipartUploadCommand({ Bucket, Key })` → `UploadId`.
2. Per part: `getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn })`. Default presign expiry is 900 s.
3. Client uploads each part to its signed URL and **must** read the `ETag` response header. For browser uploads the bucket CORS config must list `ETag` under `ExposeHeaders`, or `Complete` cannot be assembled.
4. `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`. Parts must be sorted ascending and consecutive from 1.
5. `AbortMultipartUploadCommand({ Bucket, Key, UploadId })` on cancel / cleanup.

Limits: part numbers 1–10,000; non-final part ≥ 5 MiB; single `PutObject` ≤ 5 GiB — 10 GB requires multipart.

### Size enforcement

- A single presigned `PUT`/`UploadPart` URL **cannot** cap body size — no policy condition binds it.
- `createPresignedPost` **does** support `["content-length-range", min, max]`, but only for a single-part POST (≤ 5 GiB), so it cannot carry the 10 GB flow.
- Therefore TD-01's size cap is enforced at the API layer: reject `declaredSize > 10 GiB` and `partCount > 10,000` at session creation, then complete the multipart first and use `HeadObjectCommand` to confirm the stored size afterwards. A pre-complete `HeadObject` cannot succeed: the object does not exist until `CompleteMultipartUpload` runs.

### Verification / delivery

- `HeadObjectCommand` returns `ContentLength`, `ETag`, `AcceptRanges` (no Body) — use it to verify after completion.
- `GetObjectCommand` with `Range: "bytes=start-end"` returns `206` and only the requested bytes; the `Body` is a Node `Readable` that must be consumed or destroyed.
- `response-content-disposition` / `response-content-type` overrides **must be signed** — they work on a presigned `GetObject` URL, not an anonymous request. This is how TD-08's download variant is expressed (`response-content-disposition=attachment`).

## BullMQ (v6.7.x)

### Job options that matter for the worker

```ts
await queue.add('process-video', { videoId }, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
  jobId: videoId,          // dedup: adding an existing id is skipped
  removeOnComplete: { age: 3600, count: 1000 },
});
```

- `attempts` defaults to **1**.
- `jobId` dedup only holds while the job exists — `removeOnComplete` / `removeOnFail` delete the record, after which the same id is added again. At-least-once semantics: the processor must be idempotent.
- Stalled jobs are moved back to `waiting` and reprocessed; `maxStalledCount` defaults to 1.

### Graceful shutdown

`await worker.close()` lets active jobs finish (TypeScript has no built-in timeout — add your own in `onApplicationShutdown`). Jobs not finished when the process exits are recovered as stalled by another worker.

### Connection constraint

A dedicated `Worker` that receives a custom ioredis instance **must** set `maxRetriesPerRequest: null`, or BullMQ throws. Workers create a duplicate blocking connection internally.

## @nestjs/bullmq (v12.0.x)

```ts
BullModule.forRootAsync({ inject: [queueConfig.KEY], useFactory: (cfg) => ({ connection: { host: cfg.redisHost, port: cfg.redisPort } }) })
BullModule.registerQueue({ name: 'video-processing' })
```

- `@Processor('video-processing')` on a class extending `WorkerHost`, implementing `async process(job: Job<T>)`.
- `@InjectQueue('video-processing')` to inject the `Queue` for `queue.add(...)`.
- `BullExplorer` implements `OnModuleDestroy` and closes every spawned worker — so `app.enableShutdownHooks()` in the worker bootstrap is what makes shutdown drain properly.
- `forRootAsync` accepts an optional config key: `forRootAsync(key, cfg)`.

## ioredis (v6.1.x)

- `maxRetriesPerRequest` default is **20**; commands pending beyond that are flushed with `MaxRetriesPerRequestError`.
- Set to `null` to let commands wait indefinitely (the pre-v4 default) — this is the required setting for a BullMQ worker connection.
- `enableOfflineQueue` (default `true`) queues commands while disconnected and resends on reconnect.
