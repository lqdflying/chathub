import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Header from './Header';

const mocks = vi.hoisted(() => ({
  artifactTagClosed: true,
  artifactType: 'html',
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
    artifactType: () => mocks.artifactType,
    isArtifactTagClosed: () => () => mocks.artifactTagClosed,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'artifacts.display.preview' ? 'Preview' : 'Code'),
  }),
}));

vi.stubGlobal('React', React);

describe('Artifact portal header', () => {
  beforeEach(() => {
    mocks.artifactTagClosed = true;
    mocks.artifactType = 'html';
  });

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

  it('keeps the controls visible and selects Code while the artifact is generating', () => {
    mocks.artifactTagClosed = false;

    const { container } = render(<Header />);

    const modeSwitch = container.querySelector('.ant-segmented') as HTMLElement | null;
    expect(modeSwitch).toBeTruthy();
    expect(modeSwitch?.classList.contains('ant-segmented-disabled')).toBe(true);
    expect(modeSwitch?.style.flexShrink).toBe('0');
    expect(screen.getByText('Preview')).toBeTruthy();
    expect(screen.getByText('Code').closest('.ant-segmented-item')?.classList).toContain(
      'ant-segmented-item-selected',
    );
  });
});
