import { describe, expect, it } from 'vitest';

import { dalleMissingImageKey, resolveDalleRenderItems } from './resolveItems';

describe('resolveDalleRenderItems', () => {
  it('falls back to the content prop when the store has no message', () => {
    expect(resolveDalleRenderItems([{ prompt: 'p' }], undefined, 'm1')).toEqual([
      { messageId: 'm1', prompt: 'p' },
    ]);
  });

  it('prefers live store imageId over stale prompt-only props', () => {
    const items = resolveDalleRenderItems(
      [{ prompt: 'p' }],
      {
        content: JSON.stringify([{ imageId: 'file-live', prompt: 'p' }]),
      },
      'm1',
    );
    expect(items[0]?.imageId).toBe('file-live');
  });

  it('fills imageId from message imageList when content is prompt-only', () => {
    const items = resolveDalleRenderItems(
      [{ prompt: 'p' }],
      {
        content: JSON.stringify([{ prompt: 'p' }]),
        imageList: [{ alt: 'p', id: 'file-linked', url: '' }],
      },
      'm1',
    );
    expect(items[0]?.imageId).toBe('file-linked');
  });

  it('does not attach a compact imageList onto the wrong tile', () => {
    const items = resolveDalleRenderItems(
      [{ prompt: 'a' }, { prompt: 'b' }],
      {
        content: JSON.stringify([{ prompt: 'a' }, { prompt: 'b' }]),
        imageList: [{ alt: 'b', id: 'file-b', url: '' }],
      },
      'm1',
    );
    expect(items[0]?.imageId).toBeUndefined();
    expect(items[1]?.imageId).toBeUndefined();
  });

  it('does not zip an equal-length imageList onto prompts', () => {
    const items = resolveDalleRenderItems(
      [{ prompt: 'a' }, { prompt: 'b' }],
      {
        content: JSON.stringify([{ prompt: 'a' }, { prompt: 'b' }]),
        imageList: [
          { alt: 'b', id: 'file-b', url: '' },
          { alt: 'a', id: 'file-a', url: '' },
        ],
      },
      'm1',
    );
    expect(items[0]?.imageId).toBeUndefined();
    expect(items[1]?.imageId).toBeUndefined();
  });

  it('prefers compact server metadata over blank sanitized content', () => {
    const items = resolveDalleRenderItems(
      [],
      {
        content: '',
        metadata: {
          chatImage: {
            items: [
              { attempt: 2, imageId: 'file-a', prompt: 'a', status: 'success', taskId: 'task-a' },
              { attempt: 0, prompt: 'b', status: 'pending', taskId: 'task-b' },
            ],
            operationId: 'operation-1',
            version: 1,
          },
        },
      },
      'm1',
    );

    expect(items).toEqual([
      {
        imageId: 'file-a',
        messageId: 'm1',
        prompt: 'a',
        status: 'success',
        taskAttempt: 2,
        taskCancelled: false,
        taskId: 'task-a',
      },
      {
        messageId: 'm1',
        prompt: 'b',
        status: 'pending',
        taskAttempt: 0,
        taskCancelled: false,
        taskId: 'task-b',
      },
    ]);
  });

  it('preserves compact server errors and marks cancelled tiles for localized rendering', () => {
    const items = resolveDalleRenderItems(
      [],
      {
        content: '',
        metadata: {
          chatImage: {
            items: [
              {
                attempt: 0,
                error: { errorType: 'ServerError', provider: 'openai' },
                prompt: 'a',
                status: 'error',
                taskId: 'task-a',
              },
              { attempt: 0, prompt: 'b', status: 'cancelled', taskId: 'task-b' },
            ],
            operationId: 'operation-1',
            version: 1,
          },
        },
      },
      'm1',
    );

    expect(items[0]).toMatchObject({
      error: { errorType: 'ServerError', provider: 'openai' },
      status: 'error',
      taskCancelled: false,
    });
    expect(JSON.stringify(items[0]?.error)).not.toContain('task-a');
    expect(items[1]).toMatchObject({ status: 'cancelled', taskCancelled: true });
    expect(items[1]?.error).toBeUndefined();
  });

  it('returns an empty list for non-array content', () => {
    expect(resolveDalleRenderItems({ prompts: ['p'] }, undefined, 'm1')).toEqual([]);
  });
});

describe('dalleMissingImageKey', () => {
  it('fingerprints which tiles still lack a file', () => {
    expect(dalleMissingImageKey([{ imageId: 'a' }, { prompt: 'p' } as never])).toBe('10');
  });
});
