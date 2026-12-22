import { UIChatMessage } from '@lobechat/types';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useChatStore } from '@/store/chat';

import { AssistantMessageExtra } from './index';

vi.stubGlobal('React', React);

// Mock TTS and Translate components
vi.mock('@/features/Conversation/components/Extras/TTS', () => ({
  default: ({ loading }: { loading: boolean }) => <div aria-busy={loading}>TTS Component</div>,
}));
vi.mock('@/features/Conversation/components/Extras/Translate', () => ({
  default: ({ loading }: { loading: boolean }) => (
    <div aria-busy={loading}>Translate Component</div>
  ),
}));
vi.mock('@/features/Conversation/components/Extras/Usage', () => ({
  default: vi.fn(() => <div>Usage Component</div>),
}));

const mockData: UIChatMessage = {
  content: 'test-content',
  createdAt: 0,
  id: 'abc',
  meta: { avatar: '', backgroundColor: '', description: '', tags: [], title: '' },
  role: 'assistant',
  updatedAt: 0,
};

describe('AssistantMessageExtra', () => {
  afterEach(() => {
    useChatStore.setState({ chatLoadingIds: [] });
  });

  it('should not render content if extra is undefined', async () => {
    render(<AssistantMessageExtra {...mockData} />);
    expect(screen.queryByText('Usage Component')).toBeNull();
    expect(screen.queryByText('TTS Component')).toBeNull();
    expect(screen.queryByText('Translate Component')).toBeNull();
  });

  it('should not render content if extra is defined but does not contain fromModel, tts, or translate', async () => {
    render(<AssistantMessageExtra {...mockData} extra={{}} />);
    expect(screen.queryByText('Usage Component')).toBeNull();
    expect(screen.queryByText('TTS Component')).toBeNull();
    expect(screen.queryByText('Translate Component')).toBeNull();
  });

  it('should render Usage component if extra.fromModel exists', async () => {
    render(
      <AssistantMessageExtra
        {...mockData}
        extra={{ fromModel: 'gpt-4', fromProvider: 'openai' }}
      />,
    );

    expect(screen.getByText('Usage Component')).toBeInTheDocument();
  });

  it('should render TTS component if extra.tts exists', async () => {
    render(<AssistantMessageExtra {...mockData} extra={{ tts: {} }} />);

    expect(screen.getByText('TTS Component')).toBeInTheDocument();
  });

  it('should render Translate component if extra.translate exists', async () => {
    render(<AssistantMessageExtra {...mockData} extra={{ translate: { to: 'abc' } }} />);
    expect(screen.getByText('Translate Component')).toBeInTheDocument();
  });

  it('should render both TTS and Translate components when both exist in extra', async () => {
    render(<AssistantMessageExtra {...mockData} extra={{ translate: { to: 'abc' }, tts: {} }} />);
    expect(screen.getByText('TTS Component')).toBeInTheDocument();
    expect(screen.getByText('Translate Component')).toBeInTheDocument();
  });

  it('should pass loading state to TTS and Translate components', async () => {
    useChatStore.setState({ chatLoadingIds: [mockData.id] });

    render(<AssistantMessageExtra {...mockData} extra={{ translate: { to: 'abc' }, tts: {} }} />);
    expect(screen.getByText('TTS Component')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Translate Component')).toHaveAttribute('aria-busy', 'true');
  });
});
