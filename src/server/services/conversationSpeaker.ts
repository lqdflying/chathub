import { INBOX_SESSION_ID } from '@lobechat/const';
import type { LobeChatDatabase, Transaction } from '@lobechat/database';
import { and, eq } from 'drizzle-orm';

import { agents, agentsToSessions, chatGroupsAgents, messages, sessions } from '@/database/schemas';

type Database = LobeChatDatabase | Transaction;

// Resolve the speaker from the stored parent. The model cannot select an assistant to edit.
export const findRoleParent = async (db: Database, userId: string, parentId: string) => {
  const [parent] = await db
    .select({
      agentId: messages.agentId,
      groupId: messages.groupId,
      messageOrder: messages.messageOrder,
      sessionId: messages.sessionId,
      threadId: messages.threadId,
      topicId: messages.topicId,
    })
    .from(messages)
    .where(
      and(eq(messages.id, parentId), eq(messages.userId, userId), eq(messages.role, 'assistant')),
    );
  return parent;
};

export type RoleParent = Awaited<ReturnType<typeof findRoleParent>>;

export const findSpeaker = async (db: Database, userId: string, parent: RoleParent) => {
  const fields = {
    id: agents.id,
    instructions: agents.systemRole,
    plugins: agents.plugins,
    title: agents.title,
  };
  const owned = eq(agents.userId, userId);
  if (parent.groupId) {
    if (!parent.agentId) return;
    const [member] = await db
      .select(fields)
      .from(agents)
      .innerJoin(chatGroupsAgents, eq(agents.id, chatGroupsAgents.agentId))
      .where(
        and(
          owned,
          eq(agents.id, parent.agentId),
          eq(chatGroupsAgents.userId, userId),
          eq(chatGroupsAgents.chatGroupId, parent.groupId),
          eq(chatGroupsAgents.enabled, true),
        ),
      );
    return member;
  }
  const [speaker] = await db
    .select(fields)
    .from(agents)
    .innerJoin(agentsToSessions, eq(agents.id, agentsToSessions.agentId))
    .innerJoin(sessions, eq(agentsToSessions.sessionId, sessions.id))
    .where(
      and(
        owned,
        eq(agentsToSessions.userId, userId),
        eq(sessions.userId, userId),
        parent.sessionId && parent.sessionId !== INBOX_SESSION_ID
          ? eq(sessions.id, parent.sessionId)
          : eq(sessions.slug, INBOX_SESSION_ID),
      ),
    );
  return speaker;
};
