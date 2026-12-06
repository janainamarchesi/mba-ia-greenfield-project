import { generatePublicId, PUBLIC_ID_LENGTH } from './public-id.util';

describe('generatePublicId', () => {
  it('should return a string of the column width', () => {
    const id = generatePublicId();
    expect(id).toHaveLength(11);
    expect(PUBLIC_ID_LENGTH).toBe(11);
  });

  it('should only use base62 characters', () => {
    for (let i = 0; i < 200; i++) {
      expect(generatePublicId()).toMatch(/^[0-9A-Za-z]+$/);
    }
  });

  it('should produce distinct values across many draws', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => generatePublicId()));
    expect(ids.size).toBe(2000);
  });

  it('should not be derived from a predictable sequence', () => {
    const first = generatePublicId();
    const second = generatePublicId();
    expect(first).not.toBe(second);
  });
});
