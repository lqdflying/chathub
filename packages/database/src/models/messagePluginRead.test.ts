/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest';

import { MessageModel } from './message';

describe('MessageModel plugin reads', () => {
  it('attaches plugin identity to findById results for legacy tool rows', async () => {
    const message = {
      content: 'full crawled page body',
      id: 'tool-1',
      messageOrder: 1n,
      role: 'tool',
      userId: 'user-1',
    };
    const plugin = {
      apiName: 'crawlSinglePage',
      arguments: '{}',
      error: null,
      id: 'tool-1',
      identifier: 'lobe-web-browsing',
      state: undefined,
      type: 'default',
    };
    const findFirst = vi.fn().mockResolvedValue(message);
    const findMany = vi.fn().mockResolvedValue([plugin]);
    const model = new MessageModel(
      {
        query: {
          messagePlugins: { findMany },
          messages: { findFirst },
        },
      } as any,
      'user-1',
    );

    const result = await model.findById('tool-1');

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      content: 'full crawled page body',
      plugin: { identifier: 'lobe-web-browsing' },
    });
  });
});
