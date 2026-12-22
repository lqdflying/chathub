import { isSkillName } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { ssrfSafeFetch } from 'ssrf-safe-fetch';
import { z } from 'zod';

import { SkillModel } from '@/database/models/skill';
import { appEnv } from '@/envs/app';
import {
  hashGenerationDebugValue,
  logGenerationDebugSafe,
  logSkillSelectionSave,
} from '@/libs/logger/generationDebug';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { resolveSkillToolIds, speakerSkillToolIds } from '@/server/services/skillLinks';
import { decideSkillProposal, prepareSkillTool } from '@/server/services/skillTools';
import {
  DUPLICATE_SKILL_CONTENT_MESSAGE,
  isDuplicateSkillContentError,
} from '@/services/skill/errors';
import {
  MAX_SKILL_BYTES,
  assertExpectedSkillIdentifier,
  parseSkill,
  resolveSkillSource,
  serializeSkill,
} from '@/services/skill/parser';
import { parseSkillRegistry } from '@/services/skill/registry';

const skillProcedure = authedProcedure
  .use(serverDatabase)
  .use(async (opts) =>
    opts.next({ ctx: { skillModel: new SkillModel(opts.ctx.serverDB, opts.ctx.userId) } }),
  );

const remoteSourceTypeSchema = z.enum(['github', 'registry', 'url']);
const sourceTypeSchema = z.enum(['file', 'github', 'registry', 'url']);

const asBadRequest = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof TRPCError) throw error;

    throw new TRPCError({
      cause: error,
      code: 'BAD_REQUEST',
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

const skillSourceTooLargeError = () =>
  new TRPCError({
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Skill source exceeds the size limit',
  });

const installInputSchema = z.object({
  description: z.string().max(1024).optional(),
  identifier: z.string().max(64).refine(isSkillName).optional(),
  instructions: z.string().max(MAX_SKILL_BYTES),
  name: z.string().max(64).refine(isSkillName).optional(),
  sourceRef: z.string().max(255).optional(),
  sourceType: sourceTypeSchema,
  sourceUrl: z.string().url().optional(),
});

const updateInputSchema = z.object({
  description: z.string().max(1024),
  identifier: z.string().max(64).refine(isSkillName),
  instructions: z.string().max(MAX_SKILL_BYTES),
});

const persistSkill = async (
  model: SkillModel,
  input: z.infer<typeof installInputSchema>,
  expectedIdentifier?: string,
) => {
  const { identifier, parsed, source } = asBadRequest(() => {
    if (input.sourceType === 'file' && input.sourceUrl) {
      throw new Error('Local skill files cannot include a source URL');
    }

    const parsedSkill = parseSkill(input.instructions);
    assertExpectedSkillIdentifier(parsedSkill.name, expectedIdentifier);

    return {
      identifier: input.identifier || parsedSkill.name,
      parsed: parsedSkill,
      source:
        input.sourceUrl && input.sourceType !== 'file'
          ? resolveSkillSource(input.sourceUrl, input.sourceType, input.sourceRef)
          : undefined,
    };
  });

  try {
    await model.create({
      contentHash: parsed.contentHash,
      description: input.description || parsed.description,
      identifier,
      instructions: parsed.instructions,
      name: input.name || parsed.name,
      sourceRef: source?.sourceRef || input.sourceRef,
      sourceType: source?.sourceType || input.sourceType,
      sourceUrl: source?.sourceUrl,
    });
  } catch (error) {
    if (isDuplicateSkillContentError(error)) {
      throw new TRPCError({
        cause: error,
        code: 'CONFLICT',
        message: DUPLICATE_SKILL_CONTENT_MESSAGE,
      });
    }
    throw error;
  }

  return identifier;
};

const readBoundedResponse = async (response: Response, maxBytes: number) => {
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) throw skillSourceTooLargeError();

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw skillSourceTooLargeError();
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let finished = false;

  while (!finished) {
    const { done, value } = await reader.read();
    finished = done;
    if (finished) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw skillSourceTooLargeError();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(body);
};

const fetchText = async (sourceUrl: string, maxBytes: number, authorization?: string) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const response = await ssrfSafeFetch(sourceUrl, {
      headers: authorization ? { authorization } : undefined,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Skill source returned HTTP ${response.status}`,
      });
    }
    return await readBoundedResponse(response, maxBytes);
  } finally {
    clearTimeout(timeout);
  }
};

export const skillRouter = router({
  decideSkillProposal: skillProcedure
    .input(
      z.object({
        approve: z.boolean(),
        messageId: z.string(),
        proposalHash: z.string().length(64),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const fields = {
        messageHash: hashGenerationDebugValue(input.messageId),
        operation: input.approve ? 'approve' : 'reject',
        proposalHash: hashGenerationDebugValue(input.proposalHash),
      };
      try {
        const result = await decideSkillProposal(ctx.serverDB, ctx.userId, input);
        logGenerationDebugSafe('skill_approval', {
          ...fields,
          outcome: result.status,
          shouldContinue: result.shouldContinue,
          skillHash: hashGenerationDebugValue(result.identifier),
        });
        return result;
      } catch (error) {
        logGenerationDebugSafe('skill_approval', {
          ...fields,
          outcome: error instanceof TRPCError && error.code === 'CONFLICT' ? 'conflict' : 'failed',
        });
        throw error;
      }
    }),

  getInstalledSkills: skillProcedure.query(({ ctx }) => ctx.skillModel.query()),

  getSkill: skillProcedure
    .input(z.object({ identifier: z.string().max(64) }))
    .query(({ input, ctx }) => ctx.skillModel.findById(input.identifier)),

  getTopicSkills: skillProcedure
    .input(z.object({ includeLinked: z.boolean().optional(), topicId: z.string() }))
    .query(({ ctx, input }) => ctx.skillModel.queryTopicSkills(input.topicId, input.includeLinked)),

  installSkill: skillProcedure
    .input(installInputSchema)
    .mutation(({ input, ctx }) => persistSkill(ctx.skillModel, input)),

  installSkillFromUrl: skillProcedure
    .input(
      z.object({
        authorization: z.string().max(4096).optional(),
        expectedIdentifier: z.string().max(64).refine(isSkillName).optional(),
        sourceRef: z.string().max(255).optional(),
        sourceType: remoteSourceTypeSchema,
        sourceUrl: z.string().url(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const source = asBadRequest(() =>
        resolveSkillSource(input.sourceUrl, input.sourceType, input.sourceRef),
      );
      const instructions = await fetchText(source.sourceUrl, MAX_SKILL_BYTES, input.authorization);

      return persistSkill(
        ctx.skillModel,
        {
          instructions,
          sourceRef: source.sourceRef,
          sourceType: source.sourceType,
          sourceUrl: source.sourceUrl,
        },
        input.expectedIdentifier,
      );
    }),

  prepareSkillTool: skillProcedure
    .input(
      z.object({
        apiName: z.string(),
        args: z.unknown(),
        parentId: z.string().nullish(),
        selectedIds: z.array(z.string().refine(isSkillName)),
        topicId: z.string().nullish(),
      }),
    )
    .mutation(({ ctx, input }) =>
      prepareSkillTool(ctx.skillModel, {
        ...input,
        getToolIds: () =>
          speakerSkillToolIds(ctx.serverDB, ctx.userId, input.parentId, input.topicId),
      }),
    ),

  removeSkill: skillProcedure
    .input(z.object({ identifier: z.string().max(64) }))
    .mutation(({ input, ctx }) => ctx.skillModel.delete(input.identifier)),

  resolveSkills: skillProcedure
    .input(z.object({ identifiers: z.array(z.string().refine(isSkillName)) }))
    .query(({ input, ctx }) => ctx.skillModel.resolveSkills(input.identifiers)),

  searchRegistry: skillProcedure
    .input(z.object({ query: z.string().max(100).optional() }))
    .query(async ({ input }) => {
      if (!appEnv.SKILLS_INDEX_URL) return { configured: false, items: [] };

      const url = new URL(appEnv.SKILLS_INDEX_URL);
      if (url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('Skill registry URL must be an HTTPS URL without credentials');
      }
      if (input.query?.trim()) url.searchParams.set('q', input.query.trim());

      const raw = await fetchText(url.toString(), 1024 * 1024);
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new Error('Skill registry returned invalid JSON');
      }

      return {
        configured: true,
        items: parseSkillRegistry(payload, input.query),
      };
    }),

  setSkillToolLinks: skillProcedure
    .input(
      z.object({
        identifier: z.string().refine(isSkillName),
        linkedToolIds: z.array(z.string().min(1)),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const [skill] = await ctx.skillModel.query([input.identifier]);
      if (!skill) throw new TRPCError({ code: 'NOT_FOUND' });
      // Keep unavailable links removable without accepting new unknown tools.
      const existing = new Set(skill.linkedToolIds);
      const added = [...new Set(input.linkedToolIds)].filter((id) => !existing.has(id));
      const allowed = new Set(await resolveSkillToolIds(ctx.serverDB, ctx.userId, added));
      if (added.some((id) => !allowed.has(id))) throw new TRPCError({ code: 'BAD_REQUEST' });
      const saved = await ctx.skillModel.setSkillToolLinks(input.identifier, input.linkedToolIds);
      if (!saved) throw new TRPCError({ code: 'NOT_FOUND' });
    }),

  toggleTopicSkill: skillProcedure
    .input(
      z.object({
        debugSpanId: z.string().optional(),
        enabled: z.boolean(),
        identifier: z.string().refine(isSkillName),
        topicId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const ids = await ctx.skillModel.toggleTopicSkill(
          input.topicId,
          input.identifier,
          input.enabled,
        );
        if (!ids)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Could not change topic skills.' });
        logSkillSelectionSave(input.topicId, 'saved', ids.length, input);
        return ids;
      } catch (error) {
        logSkillSelectionSave(input.topicId, 'failed', undefined, input);
        throw error;
      }
    }),

  updateSkill: skillProcedure.input(updateInputSchema).mutation(async ({ input, ctx }) => {
    const parsed = asBadRequest(() => parseSkill(serializeSkill(input)));

    try {
      const updated = await ctx.skillModel.update(input.identifier, {
        contentHash: parsed.contentHash,
        description: parsed.description,
        instructions: parsed.instructions,
      });
      if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      if (isDuplicateSkillContentError(error)) {
        throw new TRPCError({
          cause: error,
          code: 'CONFLICT',
          message: DUPLICATE_SKILL_CONTENT_MESSAGE,
        });
      }
      throw error;
    }
  }),
});

export type SkillRouter = typeof skillRouter;
