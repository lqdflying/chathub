import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { createCompactionFingerprint } from '@/helpers/contextCompaction';
import { DalleManifest } from '@/tools/dalle';
import { SandboxIdentifier } from '@/tools/sandbox/const';
import { WebBrowsingManifest } from '@/tools/web-browsing';

import {
  sanitizeServerToolMessageForClient,
  sanitizeServerToolMessagesForClient,
} from './serverToolMessage';

const toolMessage = (overrides: Partial<UIChatMessage> = {}) =>
  ({
    content: 'full tool output',
    id: 'tool-1',
    metadata: { serverExecuted: true },
    plugin: { identifier: 'mcp__example' },
    pluginState: { result: 'full tool output' },
    role: 'tool',
    ...overrides,
  }) as UIChatMessage;

describe('sanitizeServerToolMessageForClient', () => {
  it('restores pending skill cards and load markers without legacy instructions', () => {
    for (const content of [
      { identifier: 'reviewer', proposalHash: 'a'.repeat(64), status: 'pending' },
      { contentHash: 'hash', identifier: 'reviewer', name: 'reviewer', status: 'loaded' },
      { identifier: 'reviewer', status: 'approved' },
      {
        contentHash: 'v2',
        descriptionChanged: true,
        identifier: 'reviewer',
        instructionsChanged: false,
        status: 'approved',
      },
    ]) {
      const row = toolMessage({
        content: JSON.stringify({ ...content, instructions: 'legacy body' }),
        plugin: {
          apiName: content.status === 'loaded' ? 'load_skill' : 'update_skill',
          arguments: '{}',
          identifier: 'lobe-skill-loader',
          type: 'builtin',
        },
      });
      const sanitized = sanitizeServerToolMessageForClient(row);
      expect(JSON.parse(sanitized.content)).toEqual(content);
      expect(createCompactionFingerprint({ messages: [sanitized] })).toBe(
        createCompactionFingerprint({ messages: [row] }),
      );
    }
  });

  it('replaces completed server-tool content and state with a success flag', () => {
    const result = sanitizeServerToolMessageForClient(toolMessage());

    expect(result.content).toBe('');
    expect(result.pluginState).toEqual({ success: true });
    expect(result.id).toBe('tool-1');
  });

  it('uses persisted success when a finished tool has no plugin state', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        content: '{"stdout":"ok","success":true}',
        metadata: { serverExecuted: true, serverToolSuccess: true },
        pluginState: undefined,
      }),
    );

    expect(result.content).toBe('');
    expect(result.pluginState).toEqual({ success: true });
  });

  it('sanitizes flagged rows that do not include a plugin join', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        content: 'full crawled page body',
        metadata: { serverExecuted: true, serverToolSuccess: true },
        plugin: undefined,
        pluginState: undefined,
      }),
    );

    expect(result.content).toBe('');
    expect(result.pluginState).toEqual({ success: true });
  });

  it('keeps an empty pending MCP row pending without exposing recovery state', () => {
    const pending = toolMessage({
      content: '',
      plugin: { identifier: 'mcp__example' },
      pluginState: undefined,
    });
    const recovering = toolMessage({
      content: '',
      plugin: { identifier: 'mcp__example' },
      pluginState: { chathubMcpResultRecovery: { status: 'pending' } },
    });

    expect(sanitizeServerToolMessageForClient(pending)).toEqual({
      ...pending,
      compactionToolDigest: expect.stringMatching(/^[\da-f]{64}$/),
    });
    const result = sanitizeServerToolMessageForClient(recovering);
    expect(result.content).toBe('');
    expect(result.pluginState).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('chathubMcpResultRecovery');
  });

  it('classifies historical no-state Sandbox results from content', () => {
    const success = sanitizeServerToolMessageForClient(
      toolMessage({
        content: '{"stdout":"ok","success":true}',
        metadata: undefined,
        plugin: { identifier: SandboxIdentifier },
        pluginState: undefined,
      }),
    );
    const failure = sanitizeServerToolMessageForClient(
      toolMessage({
        content: '{"success":false}',
        metadata: undefined,
        plugin: { identifier: SandboxIdentifier },
        pluginState: undefined,
      }),
    );

    expect(success.pluginState).toEqual({ success: true });
    expect(failure.pluginState).toEqual({ success: false });
  });

  it('keeps a historical web-browsing error failed', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        content: 'DeepSeek request failed',
        metadata: undefined,
        plugin: { identifier: WebBrowsingManifest.identifier },
        pluginState: undefined,
      }),
    );

    expect(result.pluginState).toEqual({ success: false });
  });

  it('sanitizes legacy built-in server tools without the metadata marker', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        metadata: undefined,
        plugin: { identifier: WebBrowsingManifest.identifier },
      }),
    );

    expect(result.pluginState).toEqual({ success: true });
  });

  it('sanitizes legacy MCP results using the recovery marker', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        metadata: undefined,
        pluginState: { chathubMcpResultRecovery: { status: 'persisted' } },
      }),
    );

    expect(result.content).toBe('');
    expect(result.pluginState).toEqual({ success: true });
  });

  it('honors a persisted failure even when plugin state is present', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        metadata: { serverExecuted: true, serverToolSuccess: false },
        pluginState: { results: [] },
      }),
    );

    expect(result.pluginState).toEqual({ success: false });
  });

  it('strips error details and marks the tool failed', () => {
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        content: 'upstream failed',
        error: { message: 'upstream failed' } as any,
        pluginState: undefined,
      }),
    );

    expect(result.content).toBe('');
    expect(result.error).toBeUndefined();
    expect(result.pluginState).toEqual({ success: false });
  });

  it('clears server DALL·E content while preserving compact image metadata', () => {
    const metadata = {
      chatImage: {
        items: [
          {
            attempt: 0,
            imageId: 'file-1',
            prompt: 'a cat',
            status: 'success' as const,
            taskId: 'task-1',
          },
        ],
        operationId: 'operation-1',
        version: 1 as const,
      },
      serverExecuted: true,
    };
    const result = sanitizeServerToolMessageForClient(
      toolMessage({
        content: 'full model-facing image result',
        metadata,
        plugin: { identifier: DalleManifest.identifier },
      }),
    );

    expect(result.content).toBe('');
    expect(result.pluginState).toBeUndefined();
    expect(result.metadata).toEqual(metadata);
    expect(result.compactionToolDigest).toMatch(/^[\da-f]{64}$/);
  });

  it('leaves loading messages and browser-run tools untouched', () => {
    const loading = toolMessage({ content: LOADING_FLAT, pluginState: undefined });
    const dalle = toolMessage({
      metadata: undefined,
      plugin: { identifier: DalleManifest.identifier },
      pluginState: { images: ['https://example.com/image.png'] },
    });
    const browserTool = toolMessage({
      metadata: undefined,
      plugin: { identifier: 'browser-tool' },
    });

    expect(sanitizeServerToolMessageForClient(loading)).toBe(loading);
    expect(sanitizeServerToolMessageForClient(dalle)).toBe(dalle);
    expect(sanitizeServerToolMessageForClient(browserTool)).toBe(browserTool);
  });

  it('sanitizes arrays without changing browser-run rows', () => {
    const browserTool = toolMessage({
      metadata: undefined,
      plugin: { identifier: 'browser-tool' },
    });
    const result = sanitizeServerToolMessagesForClient([toolMessage(), browserTool]);

    expect(result[0].pluginState).toEqual({ success: true });
    expect(result[1]).toBe(browserTool);
  });
});
