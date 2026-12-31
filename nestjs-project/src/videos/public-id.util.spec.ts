import { generatePublicId, PUBLIC_ID_LENGTH } from './public-id.util';

describe('generatePublicId', () => {
  it('should generate an 11-character URL-safe string by default', () => {
    const id = generatePublicId();
    expect(id).toHaveLength(PUBLIC_ID_LENGTH);
    expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('should generate unique IDs across a large sample', () => {
    const sampleSize = 1000;
    const ids = new Set<string>();
    for (let i = 0; i < sampleSize; i++) {
      ids.add(generatePublicId());
    }
    expect(ids.size).toBe(sampleSize);
  });

  it('should respect custom length parameter', () => {
    const id = generatePublicId(16);
    expect(id).toHaveLength(16);
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });
});
