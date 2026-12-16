import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { skillService } from '@/services/skill';
import { skillProposalHash } from '@/services/skill/proposal';

import SkillLoaderRender from './index';

vi.stubGlobal('React', React);

vi.mock('@/services/skill', () => ({
  skillService: { decideSkillProposal: vi.fn(), getSkill: vi.fn() },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: { getState: () => ({ activeId: 'assistant', internal_dispatchMessage: vi.fn() }) },
}));
vi.mock('@/store/skill', () => ({
  useSkillStore: { getState: () => ({ refreshSkills: vi.fn() }) },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { name: string }) =>
      key === 'skillLoader.loaded' ? `Loaded skill: ${params?.name}` : key,
  }),
}));

const renderSkillLoader = (content: any) =>
  render(<SkillLoaderRender args={{}} content={content} messageId="message-1" />);

describe('SkillLoaderRender', () => {
  it('renders a compact loaded marker', () => {
    renderSkillLoader({
      contentHash: 'hash-reviewer',
      identifier: 'reviewer',
      name: 'reviewer',
      status: 'loaded',
    });

    expect(screen.getByText('Loaded skill: reviewer')).toBeTruthy();
  });

  it('shows the proposed changes before approving the exact draft', async () => {
    const args = { description: 'Review diffs', instructions: 'Read tests', name: 'reviewer' };
    const proposalHash = skillProposalHash(args, 'v1');
    vi.mocked(skillService.getSkill).mockResolvedValue({
      contentHash: 'v1',
      description: 'Review code',
      instructions: 'Read code',
    } as any);
    vi.mocked(skillService.decideSkillProposal).mockResolvedValue({
      identifier: 'reviewer',
      status: 'approved',
    });
    render(
      <SkillLoaderRender
        args={args}
        content={{ baseHash: 'v1', identifier: 'reviewer', proposalHash, status: 'pending' }}
        messageId="message-1"
      />,
    );
    expect(await screen.findByText('- Review code')).toBeTruthy();
    expect(screen.getByText('+ Read tests')).toBeTruthy();
    expect(skillService.decideSkillProposal).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'skillLoader.approveUpdate' }));
    await waitFor(() =>
      expect(skillService.decideSkillProposal).toHaveBeenCalledWith(
        'message-1',
        proposalHash,
        true,
      ),
    );
    expect(await screen.findByText('skillLoader.approved')).toBeTruthy();
  });

  it('allows rejecting a new skill without installing it', async () => {
    const args = { description: 'Review diffs', instructions: 'Read tests', name: 'reviewer' };
    const proposalHash = skillProposalHash(args);
    vi.mocked(skillService.decideSkillProposal).mockResolvedValue({
      identifier: args.name,
      status: 'rejected',
    });
    render(
      <SkillLoaderRender
        args={args}
        content={{ identifier: args.name, proposalHash, status: 'pending' }}
        messageId="message-2"
      />,
    );
    expect(screen.getByText('Read tests')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'skillLoader.reject' }));
    expect(await screen.findByText('skillLoader.rejected')).toBeTruthy();
    expect(skillService.decideSkillProposal).toHaveBeenCalledWith('message-2', proposalHash, false);
  });

  it('renders nothing for malformed content', () => {
    const { container } = renderSkillLoader({ identifier: 'reviewer', status: 'loaded' });

    expect(container.innerHTML).toBe('');
  });
});
