import type { UIChatMessage } from '@lobechat/types';

// Parallel members share the user's turn but each owns its own tool calls.
export const findLatestToolTurn = (
  rows: UIChatMessage[],
  threadId?: string | null,
  memberId?: string | null,
) =>
  rows.findLast(
    (row) =>
      (row.threadId ?? null) === (threadId ?? null) &&
      (row.role === 'user' ||
        (row.role === 'assistant' && (!memberId || row.agentId === memberId))),
  );

export const currentToolParent = (rows: UIChatMessage[], tool: UIChatMessage) => {
  const parent = rows.find((row) => row.id === tool.parentId);
  if (parent?.role !== 'assistant' || (parent.groupId && !parent.agentId)) return;
  const memberId = parent.groupId ? parent.agentId : undefined;
  if (findLatestToolTurn(rows, tool.threadId, memberId)?.id === parent.id) return parent;
};
