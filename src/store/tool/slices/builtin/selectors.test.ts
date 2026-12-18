import { describe, expect, it } from 'vitest';

import { DalleManifest } from '@/tools/dalle';

import { ToolStoreState, initialState } from '../../initialState';
import { builtinToolSelectors } from './selectors';

describe('builtinToolSelectors', () => {
  describe('metaList', () => {
    it('keeps conversation tools out of the picker', () => {
      const ids = builtinToolSelectors
        .metaList(true)(initialState)
        .map((tool) => tool.identifier);
      for (const id of [
        'lobe-ask-user',
        'lobe-assistant-role',
        'lobe-assistant-role-read',
        'lobe-todo',
      ]) {
        expect(initialState.builtinTools.some((item) => item.identifier === id)).toBe(true);
        expect(ids).not.toContain(id);
      }
    });

    it('offers Topic History in the built-in picker without requiring image generation', () => {
      expect(builtinToolSelectors.metaList(false)(initialState)).toContainEqual(
        expect.objectContaining({ identifier: 'lobe-topic-history', type: 'builtin' }),
      );
    });

    it('should return meta list excluding Dalle when showDalle is false', () => {
      const state = {
        ...initialState,
        builtinTools: [
          { identifier: 'tool-1', manifest: { meta: { title: 'Tool 1' } } },
          { identifier: DalleManifest.identifier, manifest: { meta: { title: 'Dalle' } } },
        ],
      } as ToolStoreState;
      const result = builtinToolSelectors.metaList(false)(state);
      expect(result).toEqual([
        { author: 'ChatHub', identifier: 'tool-1', meta: { title: 'Tool 1' }, type: 'builtin' },
      ]);
    });

    it('should include Dalle when showDalle is true', () => {
      const state = {
        ...initialState,
        builtinTools: [
          { identifier: 'tool-1', manifest: { meta: { title: 'Tool 1' } } },
          { identifier: DalleManifest.identifier, manifest: { meta: { title: 'Dalle' } } },
        ],
      } as ToolStoreState;
      const result = builtinToolSelectors.metaList(true)(state);
      expect(result).toEqual([
        { author: 'ChatHub', identifier: 'tool-1', meta: { title: 'Tool 1' }, type: 'builtin' },
        {
          author: 'ChatHub',
          identifier: DalleManifest.identifier,
          meta: { title: 'Dalle' },
          type: 'builtin',
        },
      ]);
    });

    it('should hide tool when not need visible with hidden', () => {
      const state = {
        ...initialState,
        builtinTools: [
          { identifier: 'tool-1', hidden: true, manifest: { meta: { title: 'Tool 1' } } },
          { identifier: DalleManifest.identifier, manifest: { meta: { title: 'Dalle' } } },
        ],
      } as ToolStoreState;
      const result = builtinToolSelectors.metaList(false)(state);
      expect(result).toEqual([]);
    });

    it('should return an empty list if no builtin tools are available', () => {
      const state: ToolStoreState = {
        ...initialState,
        builtinTools: [],
      };
      const result = builtinToolSelectors.metaList(false)(state);
      expect(result).toEqual([]);
    });
  });
});
