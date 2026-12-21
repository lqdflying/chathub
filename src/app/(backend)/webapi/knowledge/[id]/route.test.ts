// @vitest-environment node
import { type NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const storage = vi.hoisted(() => ({
  authenticate: vi.fn(),
  lookup: vi.fn(),
  read: vi.fn(),
}));
vi.mock('@/database/server', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: storage.authenticate }));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    constructor(
      _db: unknown,
      private owner: string,
    ) {}
    findById(id: string) {
      return storage.lookup(this.owner, id);
    }
  },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileByteArray = storage.read;
  },
}));

describe('Knowledge attachments', () => {
  const read = () => GET({} as NextRequest, { params: Promise.resolve({ id: 'doc' }) });

  it('checks the signed-in owner before reading any bytes', async () => {
    storage.authenticate.mockResolvedValueOnce({}).mockResolvedValueOnce({ userId: 'other' });
    expect((await read()).status).toBe(401);
    expect((await read()).status).toBe(404);
    expect(storage.lookup).toHaveBeenCalledWith('other', 'doc');
    expect(storage.read).not.toHaveBeenCalled();
  });

  it.each(['image/png', 'application/pdf', 'text/html'])(
    'serves %s through a stable file ID',
    async (fileType) => {
      storage.authenticate.mockResolvedValue({ userId: 'owner' });
      storage.lookup.mockResolvedValue({ fileType, name: 'test file', url: 'object-key' });
      storage.read.mockResolvedValue(new Uint8Array([1, 2]));
      const res = await read();
      expect(storage.read).toHaveBeenCalledWith('object-key');
      expect(res.headers.get('content-disposition')).toContain(
        fileType === 'text/html' ? 'attachment' : 'inline',
      );
      expect(res.headers.get('cache-control')).toContain('private');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
    },
  );
});
