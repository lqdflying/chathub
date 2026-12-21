import { expect, it } from 'vitest';

import {
  getNotebookSelection,
  moveNotebookSelection,
  selectionKey,
  useNotebookSelections,
} from './selection';

it('transfers the originating draft once and preserves an explicit empty scope', () => {
  const scope = { automatic: true, notebooks: [] };
  const entry = { scope, names: [], hasPages: false };
  const draft = selectionKey('owner', 'session');
  useNotebookSelections.setState({ [draft]: entry });
  moveNotebookSelection('owner', 'session', 'topic', scope);
  expect(getNotebookSelection('owner', 'session', 'topic')).toEqual(entry);
  expect(getNotebookSelection('owner', 'session')).toBeUndefined();
  expect(getNotebookSelection('other', 'session', 'topic')).toBeUndefined();
  useNotebookSelections.setState({
    [draft]: { ...entry, scope: { automatic: false, notebooks: ['other'] } },
  });
  moveNotebookSelection('owner', 'session', 'stale', scope);
  expect(getNotebookSelection('owner', 'session', 'stale')).toBeUndefined();
  expect(getNotebookSelection('owner', 'session')?.scope.notebooks).toEqual(['other']);
});
