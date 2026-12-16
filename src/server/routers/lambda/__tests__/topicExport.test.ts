/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { topicRouter } from '../topic';

const mocks = vi.hoisted(() => ({
  createFile: vi.fn(),
  fileEnv: { S3_PUBLIC_DOMAIN: '', S3_SET_ACL: false },
  findTopic: vi.fn(),
  messages: vi.fn(),
  upload: vi.fn(),
}));

vi.mock('@/const/auth', async (load) => ({
  ...(await load<typeof import('@/const/auth')>()),
  enableAuth: true,
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/database/server', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = mocks.findTopic;
  },
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    query = mocks.messages;
  },
}));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    checkHash = async () => ({ isExist: false });
    create = mocks.createFile;
  },
}));
vi.mock('@/envs/file', () => ({ fileEnv: mocks.fileEnv }));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = async (key: string) => `https://cdn.example/${key}`;
    getUIFileUrl = async (key: string) => `https://app.example/webapi/files/${key}`;
    uploadBytes = mocks.upload;
  },
}));

const caller = topicRouter.createCaller({
  clerkAuth: { userId: 'me' },
  userId: 'me',
} as never);
const saved = { accountScope: 'user:me', topicId: 'selected' };

describe('topic.createExportFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fileEnv.S3_PUBLIC_DOMAIN = '';
    mocks.findTopic.mockResolvedValue({ id: 'selected', sessionId: 'assistant', title: 'OCI' });
    mocks.messages.mockResolvedValue([]);
    mocks.upload.mockResolvedValue({ key: 'files/abc.json' });
    mocks.createFile.mockResolvedValue({ id: 'file-id' });
  });

  it('stores the redacted transcript with the sandbox file service and returns its private link', async () => {
    mocks.messages.mockResolvedValue([
      { content: 'Hello', id: '1', role: 'user' },
      {
        content: 'earlier topic transcript',
        id: 'history',
        plugin: { identifier: 'lobe-topic-history' },
        role: 'tool',
      },
      {
        content: 'hidden output',
        id: '2',
        metadata: { serverExecuted: true },
        plugin: { arguments: 'secret arguments', identifier: 'mcp__notion' },
        role: 'tool',
      },
    ]);
    const file = await caller.createExportFile(saved);
    expect(mocks.findTopic).toHaveBeenCalledWith('selected');
    expect(mocks.messages).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'assistant', topicId: 'selected' }),
    );
    const [path, bytes, mime] = mocks.upload.mock.calls[0];
    expect(path).toMatch(/\.json$/);
    expect(mime).toBe('application/json');
    expect(JSON.parse(bytes.toString())).toEqual({
      messages: [
        { content: 'Hello', id: '1', role: 'user' },
        { content: '', id: 'history', role: 'tool' },
        { content: '', id: '2', role: 'tool' },
      ],
      topic: { id: 'selected', title: 'OCI' },
    });
    expect(file).toEqual({
      fileId: 'file-id',
      filename: 'chathub-OCI.json',
      url: 'https://app.example/webapi/files/files/abc.json',
    });
  });

  it('uses the public storage URL for a temporary group topic on public deployments', async () => {
    mocks.fileEnv.S3_PUBLIC_DOMAIN = 'https://cdn.example';
    const file = await caller.createExportFile({
      accountScope: 'user:me',
      containerId: 'group',
      isGroup: true,
      title: 'Default Topic',
      topicId: null,
    });
    expect(mocks.messages).toHaveBeenCalledWith({ groupId: 'group' });
    expect(file.url).toBe('https://cdn.example/files/abc.json');
  });

  it('rejects a changed account and missing topics before uploading', async () => {
    await expect(
      caller.createExportFile({ ...saved, accountScope: 'user:other' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.findTopic.mockResolvedValue(undefined);
    await expect(caller.createExportFile(saved)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.messages).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('reports an upload failure instead of returning a broken link', async () => {
    mocks.upload.mockRejectedValueOnce(new Error('offline'));
    await expect(caller.createExportFile(saved)).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
    expect(mocks.createFile).not.toHaveBeenCalled();
  });
});
