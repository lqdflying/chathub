import type { InstalledSkillItem } from '@lobechat/types';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { NewInstalledSkill, agents, topics, userInstalledSkills } from '../schemas';
import { LobeChatDatabase } from '../type';

export class SkillModel {
  private db: LobeChatDatabase;
  private userId: string;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
  }

  create = async (params: Omit<NewInstalledSkill, 'linkedToolIds' | 'userId'>) => {
    const [result] = await this.db
      .insert(userInstalledSkills)
      .values({ ...params, userId: this.userId })
      .onConflictDoUpdate({
        set: { ...params, updatedAt: new Date() },
        target: [userInstalledSkills.userId, userInstalledSkills.identifier],
      })
      .returning();

    return result;
  };

  delete = async (identifier: string) =>
    this.db.transaction(async (tx) => {
      await tx
        .update(agents)
        .set({
          skills: sql`${agents.skills} - ${identifier}`,
          updatedAt: new Date(),
        })
        .where(and(eq(agents.userId, this.userId), sql`${agents.skills} ? ${identifier}`));

      await tx
        .update(topics)
        .set({
          metadata: sql`jsonb_set(${topics.metadata}, '{skillIds}', (${topics.metadata}->'skillIds') - ${identifier}::text)`,
        })
        .where(
          and(
            eq(topics.userId, this.userId),
            sql`(${topics.metadata}->'skillIds') ? ${identifier}`,
          ),
        );

      return tx
        .delete(userInstalledSkills)
        .where(
          and(
            eq(userInstalledSkills.identifier, identifier),
            eq(userInstalledSkills.userId, this.userId),
          ),
        );
    });

  queryTopicSkills = async (topicId: string, includeLinked = false) => {
    const [topic] = await this.db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(and(eq(topics.id, topicId), eq(topics.userId, this.userId)));
    if (!topic) return [];
    const ids = topic.metadata?.skillIds ?? [];
    return ids.length || includeLinked ? this.query(ids, includeLinked) : [];
  };

  toggleTopicSkill = async (topicId: string, identifier: string, enabled: boolean) =>
    this.db.transaction(async (tx) => {
      const owned = and(eq(topics.id, topicId), eq(topics.userId, this.userId));
      const [topic] = await tx
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(owned)
        .for('update');
      if (!topic) return;
      const selected = new Set(topic.metadata?.skillIds);
      const [installed] = await tx
        .select({ linkedToolIds: userInstalledSkills.linkedToolIds })
        .from(userInstalledSkills)
        .where(
          and(
            eq(userInstalledSkills.userId, this.userId),
            eq(userInstalledSkills.identifier, identifier),
          ),
        );
      if (installed?.linkedToolIds.length) return;
      if (enabled) {
        if (!installed) return;
        selected.add(identifier);
      } else selected.delete(identifier);

      const skillIds = [...selected];
      await tx
        .update(topics)
        .set({ metadata: { ...topic.metadata, skillIds } })
        .where(owned);
      return skillIds;
    });

  query = async (ids?: string[], includeLinked = false): Promise<InstalledSkillItem[]> =>
    this.db
      .select({
        contentHash: userInstalledSkills.contentHash,
        createdAt: userInstalledSkills.createdAt,
        description: userInstalledSkills.description,
        identifier: userInstalledSkills.identifier,
        linkedToolIds: userInstalledSkills.linkedToolIds,
        name: userInstalledSkills.name,
        sourceRef: userInstalledSkills.sourceRef,
        sourceType: userInstalledSkills.sourceType,
        sourceUrl: userInstalledSkills.sourceUrl,
        updatedAt: userInstalledSkills.updatedAt,
      })
      .from(userInstalledSkills)
      .where(
        and(
          eq(userInstalledSkills.userId, this.userId),
          ids &&
            or(
              inArray(userInstalledSkills.identifier, ids),
              includeLinked ? sql`${userInstalledSkills.linkedToolIds} <> '[]'::jsonb` : undefined,
            ),
        ),
      )
      .orderBy(desc(userInstalledSkills.createdAt), userInstalledSkills.identifier);

  resolveSkills = async (identifiers: string[]) =>
    this.db
      .select({
        contentHash: userInstalledSkills.contentHash,
        description: userInstalledSkills.description,
        identifier: userInstalledSkills.identifier,
        instructions: userInstalledSkills.instructions,
        name: userInstalledSkills.name,
      })
      .from(userInstalledSkills)
      .where(
        and(
          eq(userInstalledSkills.userId, this.userId),
          inArray(userInstalledSkills.identifier, [...new Set(identifiers)]),
        ),
      );

  setSkillToolLinks = async (identifier: string, linkedToolIds: string[]) => {
    const [updated] = await this.db
      .update(userInstalledSkills)
      .set({ linkedToolIds: [...new Set(linkedToolIds)], updatedAt: new Date() })
      .where(
        and(
          eq(userInstalledSkills.userId, this.userId),
          eq(userInstalledSkills.identifier, identifier),
        ),
      )
      .returning({ identifier: userInstalledSkills.identifier });
    return updated;
  };

  findById = async (identifier: string) =>
    this.db.query.userInstalledSkills.findFirst({
      where: and(
        eq(userInstalledSkills.identifier, identifier),
        eq(userInstalledSkills.userId, this.userId),
      ),
    });

  update = async (
    identifier: string,
    params: { contentHash: string; description: string; instructions: string },
  ) => {
    const [result] = await this.db
      .update(userInstalledSkills)
      .set({ ...params, updatedAt: new Date() })
      .where(
        and(
          eq(userInstalledSkills.identifier, identifier),
          eq(userInstalledSkills.userId, this.userId),
        ),
      )
      .returning();

    return result;
  };

  deleteAll = async () =>
    this.db.delete(userInstalledSkills).where(eq(userInstalledSkills.userId, this.userId));
}
