/**
 * Global Jest setup for unit and integration suites.
 *
 * The default 5s timeout is too short for the integration suites that touch
 * MinIO, Redis or FFmpeg, which routinely need tens of seconds.
 */
jest.setTimeout(30_000);
