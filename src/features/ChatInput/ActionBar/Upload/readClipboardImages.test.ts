import { afterEach, describe, expect, it, vi } from 'vitest';

import { readClipboardImages } from './readClipboardImages';

const stubClipboard = (items: Array<{ getType: ReturnType<typeof vi.fn>; types: string[] }>) => {
  vi.stubGlobal('navigator', { clipboard: { read: vi.fn().mockResolvedValue(items) } });
};

describe('readClipboardImages', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns one named file per clipboard item that holds an image', async () => {
    const getType = vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    const textGetType = vi.fn();
    stubClipboard([
      { getType, types: ['text/plain', 'image/png'] },
      { getType: textGetType, types: ['text/plain'] },
    ]);

    const files = await readClipboardImages();

    expect(files).toHaveLength(1);
    expect(files[0]).toBeInstanceOf(File);
    expect(files[0].type).toBe('image/png');
    expect(files[0].name).toMatch(/^image-[a-zA-Z0-9]{12}\.png$/);
    expect(getType).toHaveBeenCalledWith('image/png');
  });

  it('returns no files when the clipboard holds only text', async () => {
    stubClipboard([{ getType: vi.fn(), types: ['text/plain'] }]);

    await expect(readClipboardImages()).resolves.toEqual([]);
  });
});
