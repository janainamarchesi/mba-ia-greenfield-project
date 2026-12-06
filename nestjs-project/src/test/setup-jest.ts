// The test database is shared and every hook now clears the Phase 03 tables
// before the Phase 02 ones, which pushes some beforeEach hooks past Jest's
// 5 s default. Raised centrally instead of per-suite.
jest.setTimeout(20_000);
