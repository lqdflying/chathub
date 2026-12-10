import { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { DalleManifest } from '@/tools/dalle';
import { SandboxIdentifier } from '@/tools/sandbox/const';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import { isPendingServerToolMessage, isServerExecutedToolMessage } from './serverToolStatus';

const message = (overrides: Partial<UIChatMessage> = {}) =>
  ({
    content: '',
    id: 'tool-1',
    metadata: { serverExecuted: true },
    plugin: { identifier: 'mcp__example' },
    role: 'tool',
    ...overrides,
  }) as UIChatMessage;

describe('isServerExecutedToolMessage', () => {
  it('recognizes flagged server tools and legacy built-ins', () => {
    expect(isServerExecutedToolMessage(message())).toBe(true);
    expect(isServerExecutedToolMessage(message({ plugin: undefined }))).toBe(true);
    expect(isPendingServerToolMessage(message({ pluginState: undefined }))).toBe(true);
    expect(
      isServerExecutedToolMessage(
        message({ metadata: undefined, plugin: { identifier: WebBrowsingManifest.identifier } }),
      ),
    ).toBe(true);
    expect(
      isServerExecutedToolMessage(
        message({ metadata: undefined, plugin: { identifier: SandboxIdentifier } }),
      ),
    ).toBe(true);
    expect(
      isServerExecutedToolMessage(
        message({
          metadata: undefined,
          pluginState: { chathubMcpResultRecovery: { status: 'persisted' } },
        }),
      ),
    ).toBe(true);
  });

  it('excludes DALL·E and unmarked browser tools', () => {
    expect(
      isServerExecutedToolMessage(message({ plugin: { identifier: DalleManifest.identifier } })),
    ).toBe(false);
    expect(
      isServerExecutedToolMessage(
        message({ metadata: undefined, plugin: { identifier: 'browser-tool' } }),
      ),
    ).toBe(false);
  });
});
