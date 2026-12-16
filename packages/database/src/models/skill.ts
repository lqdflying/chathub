import type { InstalledSkillItem } from '@lobechat/types';
import { MAX_ACTIVE_SKILLS } from '@lobechat/types';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { NewInstalledSkill, agents, topics, userInstalledSkills } from '../schemas';
import { LobeChatDatabase } from '../type';

export class SkillModel {
  private db: LobeChatDatabase;
  private userId: string;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
  }

  create = async (params: Omit<NewInstalledSkill, 'userId'>) => {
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

  queryTopicSkills = async (topicId: string) => {
    const [topic] = await this.db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(and(eq(topics.id, topicId), eq(topics.userId, this.userId)));
    const ids = topic?.metadata?.skillIds ?? [];
    return ids.length ? this.query(ids.slice(0, MAX_ACTIVE_SKILLS)) : [];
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
      if (enabled) {
        const [installed] = await tx
          .select({ identifier: userInstalledSkills.identifier })
          .from(userInstalledSkills)
          .where(
            and(
              eq(userInstalledSkills.userId, this.userId),
              eq(userInstalledSkills.identifier, identifier),
            ),
          );
        if (!installed) return;
        selected.add(identifier);
        if (selected.size > MAX_ACTIVE_SKILLS) return;
      } else selected.delete(identifier);

      const skillIds = [...selected];
      await tx
        .update(topics)
        .set({ metadata: { ...topic.metadata, skillIds } })
        .where(owned);
      return skillIds;
    });

  query = async (ids?: string[]): Promise<InstalledSkillItem[]> =>
    this.db
      .select({
        contentHash: userInstalledSkills.contentHash,
        createdAt: userInstalledSkills.createdAt,
        description: userInstalledSkills.description,
        identifier: userInstalledSkills.identifier,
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
          ids && inArray(userInstalledSkills.identifier, ids),
        ),
      )
      .orderBy(desc(userInstalledSkills.createdAt));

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
