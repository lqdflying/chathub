import { describe, expect, it } from 'vitest';

import { isToolResultSuccessful } from './status';

describe('isToolResultSuccessful', () => {
  it('accepts a successful search response', () => {
    expect(
      isToolResultSuccessful({ results: [{ title: 'Result', url: 'https://example.com' }] }),
    ).toBe(true);
  });

  it('accepts a successful crawl response', () => {
    expect(
      isToolResultSuccessful({
        results: [{ data: { content: 'page content' }, originalUrl: 'https://example.com' }],
      }),
    ).toBe(true);
  });

  it('rejects a crawl response containing an error', () => {
    expect(
      isToolResultSuccessful({
        results: [
          { data: { errorMessage: 'Failed to crawl' }, originalUrl: 'https://example.com' },
        ],
      }),
    ).toBe(false);
  });

  it('rejects a legacy crawl response containing an error', () => {
    expect(isToolResultSuccessful({ results: [{ errorMessage: 'Failed to crawl' }] })).toBe(false);
  });

  it('honors an explicit success flag and any error', () => {
    expect(isToolResultSuccessful({ success: false })).toBe(false);
    expect(isToolResultSuccessful({ success: true }, new Error('failed'))).toBe(false);
    expect(isToolResultSuccessful(undefined)).toBe(false);
  });
});
