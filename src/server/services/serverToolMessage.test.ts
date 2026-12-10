import { LOADING_FLAT } from '@lobechat/const';
import { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { DalleManifest } from '@/tools/dalle';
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
  it('replaces completed server-tool content and state with a success flag', () => {
    const result = sanitizeServerToolMessageForClient(toolMessage());

    expect(result.content).toBe('');
    expect(result.pluginState).toEqual({ success: true });
    expect(result.id).toBe('tool-1');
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

  it('leaves loading messages and browser-run tools untouched', () => {
    const loading = toolMessage({ content: LOADING_FLAT, pluginState: undefined });
    const dalle = toolMessage({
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
