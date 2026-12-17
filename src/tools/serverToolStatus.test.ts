import { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { DalleManifest } from '@/tools/dalle';
import { MemoryManifest } from '@/tools/memory';
import { SandboxIdentifier } from '@/tools/sandbox/const';
import { SkillLoaderManifest } from '@/tools/skills';
import { TopicHistoryIdentifier } from '@/tools/topicHistory';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import {
  getServerToolSuccess,
  isPendingServerToolMessage,
  isServerExecutedToolMessage,
} from './serverToolStatus';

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
  it('classifies Topic History rows created without worker metadata', () => {
    const row = message({
      metadata: undefined,
      plugin: { apiName: 'readTopic', arguments: '{}', identifier: TopicHistoryIdentifier, type: 'builtin' },
    });
    expect(isServerExecutedToolMessage(row)).toBe(true);
    expect(isPendingServerToolMessage(row)).toBe(true);
    const completed = { ...row, content: '{"messages":[]}' };
    expect(isPendingServerToolMessage(completed)).toBe(false);
    expect(getServerToolSuccess(completed)).toBe(true);
    expect(getServerToolSuccess({ ...row, content: '{"error":"Topic not found."}' })).toBe(false);
  });

  it('recognizes flagged server tools and legacy built-ins', () => {
    expect(isServerExecutedToolMessage(message())).toBe(true);
    expect(isServerExecutedToolMessage(message({ plugin: undefined }))).toBe(true);
    expect(isPendingServerToolMessage(message({ pluginState: undefined }))).toBe(true);
    expect(
      isPendingServerToolMessage(
        message({
          pluginState: { chathubMcpResultRecovery: { status: 'pending' } },
        }),
      ),
    ).toBe(true);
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

  it('recognizes server DALL·E rows but excludes unmarked browser rows', () => {
    expect(
      isServerExecutedToolMessage(message({ plugin: { identifier: DalleManifest.identifier } })),
    ).toBe(true);
    expect(
      isServerExecutedToolMessage(
        message({ metadata: undefined, plugin: { identifier: DalleManifest.identifier } }),
      ),
    ).toBe(false);
    expect(
      isServerExecutedToolMessage(
        message({ metadata: undefined, plugin: { identifier: 'browser-tool' } }),
      ),
    ).toBe(false);
  });
});

describe('getServerToolSuccess', () => {
  it('classifies historical Sandbox, memory, and skill results from content', () => {
    expect(
      getServerToolSuccess(
        message({
          content: '{"stdout":"ok","success":true}',
          metadata: undefined,
          plugin: { identifier: SandboxIdentifier },
        }),
      ),
    ).toBe(true);
    expect(
      getServerToolSuccess(
        message({
          content: '{"saved":true}',
          metadata: undefined,
          plugin: { identifier: MemoryManifest.identifier },
        }),
      ),
    ).toBe(true);
    expect(
      getServerToolSuccess(
        message({
          content: '{"status":"loaded"}',
          metadata: undefined,
          plugin: { identifier: SkillLoaderManifest.identifier },
        }),
      ),
    ).toBe(true);
  });

  it('keeps historical failures and web-browsing errors failed', () => {
    expect(
      getServerToolSuccess(
        message({
          content: '{"success":false}',
          metadata: undefined,
          plugin: { identifier: SandboxIdentifier },
        }),
      ),
    ).toBe(false);
    expect(
      getServerToolSuccess(
        message({
          content: 'DeepSeek request failed',
          metadata: undefined,
          plugin: { identifier: WebBrowsingManifest.identifier },
        }),
      ),
    ).toBe(false);
  });
});
