import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatWorkspaceVisible } from '@/features/Conversation/context/ChatWorkspaceVisible';
import { conversationToolsService } from '@/services/conversationTools';
import { KnowledgeIdentifier } from '@/tools/knowledge/model';

import ConversationRender from './Render';
import { AskUserIdentifier, RoleIdentifier, RoleReadIdentifier, TodoIdentifier } from './index';

vi.stubGlobal('React', React);
const save = vi.hoisted(() => vi.fn());
const pending = { proposalHash: 'a'.repeat(64), status: 'pending' };
const questions = [
  { question: 'Choose a format', options: ['PDF', 'JSON'], recommended: 'JSON' },
  { question: 'Choose sections', options: ['Summary', 'Notes'], multiple: true },
  { question: 'Any constraints?' },
];
vi.mock('@/services/conversationTools', () => ({
  conversationToolsService: { previewRole: vi.fn() },
}));
vi.mock('@/store/chat/slices/plugin/action', () => ({ decideConversationTool: save }));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign((select: Function) => select({}), { getState: vi.fn() }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatSelectors: {
    activeRawChats: () => [
      { agentId: 'a', groupId: 'group', id: 'parent', role: 'assistant' },
      { agentId: 'b', groupId: 'group', id: 'peer', role: 'assistant' },
      {
        groupId: 'group',
        id: 'ask',
        role: 'tool',
        parentId: 'parent',
        plugin: { identifier: AskUserIdentifier },
        content: JSON.stringify(pending),
      },
    ],
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, opts?: { name?: string }) => opts?.name ?? key }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe('conversation tool cards', () => {
  it.each([
    ['kb_create', 'approved', 'knowledgeCreated'],
    ['kb_update', 'approved', 'knowledgeUpdated'],
    ['kb_attach', 'approved', 'knowledgeAttached'],
    ['kb_delete', 'approved', 'knowledgeTrashed'],
    ['kb_create', 'rejected', 'knowledgeRejected'],
  ])('shows a Knowledge Base receipt for %s %s', (apiName, status, label) => {
    render(
      <ConversationRender
        apiName={apiName}
        args={{}}
        content={{ pageId: 'page', status }}
        identifier={KnowledgeIdentifier}
        messageId="kb"
      />,
    );
    expect(screen.getByText('conversationTools.' + label)).toBeTruthy();
    expect(screen.queryByText('conversationTools.' + status)).toBeNull();
  });
  const ask = (content: object = pending) => (
    <ConversationRender
      args={{ questions }}
      content={content}
      identifier={AskUserIdentifier}
      messageId="ask"
    />
  );
  it('keeps a question and its draft in the topic when mobile Back hides it', async () => {
    const view = (visible: boolean) => (
      <ChatWorkspaceVisible value={visible}>{ask()}</ChatWorkspaceVisible>
    );
    const { rerender } = render(view(true));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Any constraints?'), { target: { value: 'My draft' } });
    rerender(view(false));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).not.toHaveBeenCalled();
    rerender(view(true));
    expect(within(await screen.findByRole('dialog')).getByDisplayValue('My draft')).toBeTruthy();
  });
  it('opens the popup, waits for explicit choices and displays saved answers after reload', async () => {
    const { unmount } = render(ask());
    const dialog = within(await screen.findByRole('dialog'));
    const submit = dialog.getByText('conversationTools.submit').closest('button')!;
    expect(submit.disabled).toBe(true);
    expect((dialog.getByRole('radio', { name: /JSON/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(dialog.getByText('JSON'));
    fireEvent.click(dialog.getByText('Summary'));
    fireEvent.click(dialog.getByText('Notes'));
    fireEvent.change(dialog.getByLabelText('Any constraints?'), {
      target: { value: 'Keep it brief' },
    });
    fireEvent.click(submit);
    const answers = [
      { choices: ['JSON'] },
      { choices: ['Summary', 'Notes'] },
      { choices: [], text: 'Keep it brief' },
    ];
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.any(Function), {
        decision: { action: 'submit', answers },
        messageId: 'ask',
        proposalHash: pending.proposalHash,
      }),
    );
    unmount();
    render(ask({ answers, status: 'answered' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Keep it brief')).toBeTruthy();
    expect(screen.getByText('Choose a format')).toBeTruthy();
  });
  it('keeps a dismissed request pending and skips only on an explicit click', async () => {
    const { container } = render(ask());
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(container).getByRole('button', { name: 'conversationTools.answer' }));
    fireEvent.click(await screen.findByText('conversationTools.skip'));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ decision: { action: 'skip' } }),
      ),
    );
  });
  it('shows the server-verified assistant and diff before allowing approval', async () => {
    vi.mocked(conversationToolsService.previewRole).mockResolvedValue({
      id: 'agent',
      instructions: 'Previous',
      proposed: 'Replacement',
      title: 'Editor',
    });
    render(
      <ConversationRender
        args={{}}
        content={pending}
        identifier={RoleIdentifier}
        messageId="role"
      />,
    );
    const approve = screen.getByRole('button', { name: 'conversationTools.approve' });
    expect(approve.hasAttribute('disabled')).toBe(true);
    expect(await screen.findByText('Editor')).toBeTruthy();
    expect(screen.getByText(/- Previous/)).toBeTruthy();
    expect(screen.getByText(/\+ Replacement/)).toBeTruthy();
    expect(approve.hasAttribute('disabled')).toBe(false);
    fireEvent.click(approve);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.any(Function), {
        decision: { action: 'approve' },
        messageId: 'role',
        proposalHash: pending.proposalHash,
      }),
    );
  });
  it('shows a role read receipt without exposing instructions or requesting approval', () => {
    render(
      <ConversationRender
        args={{}}
        content={{ instructions: 'Secret role', status: 'roleRead' }}
        identifier={RoleReadIdentifier}
        messageId="read"
      />,
    );
    expect(screen.getByText('conversationTools.roleRead')).toBeTruthy();
    expect(screen.queryByText('Secret role')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('renders a progress checklist without requesting user input', () => {
    render(
      <ConversationRender
        args={{}}
        content={{
          todos: [
            { task: 'Read', status: 'completed' },
            { task: 'Verify', status: 'in_progress' },
          ],
        }}
        identifier={TodoIdentifier}
        messageId="todo"
      />,
    );
    expect(screen.getByText('Read').closest('del')).toBeTruthy();
    expect(screen.getByText('Verify')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
