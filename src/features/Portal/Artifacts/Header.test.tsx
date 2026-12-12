import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import Header from './Header';

const mocks = vi.hoisted(() => ({
  closeArtifact: vi.fn(),
  setState: vi.fn(),
  title: 'A very long artifact title that must shrink instead of hiding the preview controls',
}));

vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        closeArtifact: mocks.closeArtifact,
        portalArtifactDisplayMode: 'preview',
      }),
    { setState: mocks.setState },
  ),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: {
    artifactMessageId: () => 'artifact-message',
    artifactTitle: () => mocks.title,
    artifactType: () => 'html',
    isArtifactTagClosed: () => () => true,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'artifacts.display.preview' ? 'Preview' : 'Code'),
  }),
}));

vi.stubGlobal('React', React);

describe('Artifact portal header', () => {
  it('keeps both preview mode controls visible when the artifact title is long', () => {
    const { container } = render(<Header />);

    const titleRow = screen.getByText(mocks.title).parentElement as HTMLElement;
    expect(['0', '0px']).toContain(titleRow.style.minWidth);
    expect(['1', '1 1 0%', '1 1 0']).toContain(titleRow.style.flex);

    const modeSwitch = container.querySelector('.ant-segmented') as HTMLElement | null;
    expect(modeSwitch).toBeTruthy();
    expect(modeSwitch?.style.flexShrink).toBe('0');
    expect(screen.getByText('Preview')).toBeTruthy();
    expect(screen.getByText('Code')).toBeTruthy();
  });
});
