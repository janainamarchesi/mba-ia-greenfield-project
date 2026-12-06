// The Nest app now boots BullMQ (Redis) and StorageService (MinIO bucket
// check), which pushes beforeAll past Jest's 5 s default on a cold start.
// Raised here rather than per-suite so every e2e spec shares one value.
jest.setTimeout(30_000);
