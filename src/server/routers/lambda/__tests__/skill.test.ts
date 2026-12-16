import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerDB } from '@/database/core/db-adaptor';
import { SkillModel } from '@/database/models/skill';
import { hashGenerationDebugValue } from '@/libs/logger/generationDebug';
import * as skillTools from '@/server/services/skillTools';
import { MAX_SKILL_BYTES } from '@/services/skill/parser';

import { skillRouter } from '../skill';

const ssrfSafeFetch = vi.hoisted(() => vi.fn());

vi.mock('@/const/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/const/auth')>()),
  enableAuth: true,
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(),
}));

vi.mock('@/database/models/skill');

vi.mock('ssrf-safe-fetch', () => ({ ssrfSafeFetch }));

const skillDocument = `---
name: summarize-text
description: Summarize a document.
---

Summarize the supplied document.
`;

describe('skillRouter', () => {
  const create = vi.fn();
  const update = vi.fn();
  const toggleTopicSkill = vi.fn();

  const createCaller = () =>
    skillRouter.createCaller({
      clerkAuth: { userId: 'account-a' },
      userId: 'account-a',
    } as never);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerDB).mockResolvedValue({} as never);
    vi.mocked(SkillModel).mockImplementation(
      () =>
        ({
          create,
          delete: vi.fn(),
          findById: vi.fn(),
          query: vi.fn(),
          toggleTopicSkill,
          update,
        }) as never,
    );
    create.mockResolvedValue(undefined);
    update.mockResolvedValue({ identifier: 'summarize-text' });
    ssrfSafeFetch.mockResolvedValue(new Response(skillDocument, { status: 200 }));
  });

  describe('skill diagnostics', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    const selection = {
      debugSpanId: 'gd_0123456789abcdef',
      enabled: true,
      identifier: 'private-skill',
      topicId: 'private-topic',
    };

    it('correlates committed selections and failures and ignores invalid debug IDs', async () => {
      vi.stubEnv('CHATHUB_GENERATION_DEBUG', '1');
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const caller = createCaller();
      toggleTopicSkill
        .mockResolvedValueOnce(['private-skill'])
        .mockRejectedValueOnce(new Error('private-error'));
      await expect(caller.toggleTopicSkill(selection)).resolves.toEqual(['private-skill']);
      await expect(
        caller.toggleTopicSkill({ ...selection, debugSpanId: 'private-span' }),
      ).rejects.toThrow('private-error');
      const records = log.mock.calls
        .filter(([prefix]) => prefix === '[chathub-generation-debug:skill_selection_save]')
        .map(([, data]) => JSON.parse(data));
      expect(records).toHaveLength(2);
      expect(records[0]).toMatchObject({
        enabled: true,
        operation: 'toggle',
        outcome: 'saved',
        selectedCount: 1,
        skillHash: hashGenerationDebugValue(selection.identifier),
        spanId: selection.debugSpanId,
        topicHash: hashGenerationDebugValue(selection.topicId),
      });
      expect(records[1].outcome).toBe('failed');
      expect(records[1]).not.toHaveProperty('spanId');
      expect(JSON.stringify(records)).not.toContain('private-');
    });

    it('leaves selection behavior unchanged with debug disabled', async () => {
      vi.stubEnv('CHATHUB_GENERATION_DEBUG', '0');
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      toggleTopicSkill.mockResolvedValueOnce([]);
      await expect(
        createCaller().toggleTopicSkill({ ...selection, enabled: false }),
      ).resolves.toEqual([]);
      expect(log.mock.calls.flat().join(' ')).not.toContain('chathub-generation-debug');
    });

    it('correlates a draft with the decision without logging its content or authorization hash', async () => {
      vi.stubEnv('CHATHUB_GENERATION_DEBUG', '1');
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const caller = createCaller();
      const draft = await caller.prepareSkillTool({
        apiName: 'create_skill',
        selectedIds: [],
        topicId: selection.topicId,
        args: {
          description: 'private-description',
          instructions: 'private-body',
          name: selection.identifier,
        },
      });
      const proposalHash = 'proposalHash' in draft ? draft.proposalHash : undefined;
      if (!proposalHash) throw new Error('Expected a proposal');
      const decision = {
        approve: true,
        messageId: 'private-message',
        proposalHash,
      };
      vi.spyOn(skillTools, 'decideSkillProposal')
        .mockResolvedValueOnce({
          identifier: selection.identifier,
          shouldContinue: true,
          status: 'approved',
        })
        .mockResolvedValueOnce({
          identifier: selection.identifier,
          shouldContinue: true,
          status: 'rejected',
        })
        .mockRejectedValueOnce(new TRPCError({ code: 'CONFLICT', message: 'private-error' }));
      await caller.decideSkillProposal(decision);
      await caller.decideSkillProposal({
        ...decision,
        approve: false,
        messageId: 'private-other-message',
      });
      await expect(caller.decideSkillProposal(decision)).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      const records = log.mock.calls
        .filter(([prefix]) => prefix === '[chathub-generation-debug:skill_approval]')
        .map(([, data]) => JSON.parse(data));
      expect(records.map((record) => record.outcome)).toEqual([
        'pending',
        'approved',
        'rejected',
        'conflict',
      ]);
      for (const record of records)
        expect(record.proposalHash).toBe(hashGenerationDebugValue(proposalHash));
      expect(records[0].skillHash).toBe(hashGenerationDebugValue(selection.identifier));
      expect(records[1].skillHash).toBe(records[0].skillHash);
      expect(records[2].operation).toBe('reject');
      expect(JSON.stringify(records)).not.toContain('private-');
      expect(JSON.stringify(records)).not.toContain(proposalHash);
    });
  });

  it('maps malformed skill documents to BAD_REQUEST', async () => {
    await expect(
      createCaller().installSkill({ instructions: 'not a skill', sourceType: 'url' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(create).not.toHaveBeenCalled();
  });

  it('persists a local skill file without a remote source URL', async () => {
    await createCaller().installSkill({
      instructions: skillDocument,
      sourceRef: 'summarize-text.skill',
      sourceType: 'file',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'summarize-text',
        sourceRef: 'summarize-text.skill',
        sourceType: 'file',
        sourceUrl: undefined,
      }),
    );
  });

  it('rejects a local skill file that includes a source URL', async () => {
    await expect(
      createCaller().installSkill({
        instructions: skillDocument,
        sourceType: 'file',
        sourceUrl: 'https://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(create).not.toHaveBeenCalled();
  });

  it('does not accept local files through the remote URL installer', async () => {
    await expect(
      createCaller().installSkillFromUrl({
        sourceType: 'file' as never,
        sourceUrl: 'https://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(ssrfSafeFetch).not.toHaveBeenCalled();
  });

  it('maps invalid source URLs to BAD_REQUEST', async () => {
    await expect(
      createCaller().installSkillFromUrl({
        sourceType: 'url',
        sourceUrl: 'http://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(ssrfSafeFetch).not.toHaveBeenCalled();
  });

  it('maps a registry identifier mismatch to BAD_REQUEST', async () => {
    await expect(
      createCaller().installSkillFromUrl({
        expectedIdentifier: 'reviewer',
        sourceType: 'registry',
        sourceUrl: 'https://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    {
      code: '23505',
      constraint: 'user_installed_skills_user_hash_unique',
    },
    {
      cause: {
        code: '23505',
        message:
          'duplicate key value violates unique constraint user_installed_skills_user_hash_unique',
      },
    },
  ])('maps duplicate content errors to CONFLICT', async (databaseError) => {
    create.mockRejectedValueOnce(databaseError);

    await expect(
      createCaller().installSkill({ instructions: skillDocument, sourceType: 'url' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'A skill with identical content is already installed under a different identifier',
    });
  });

  it('maps non-success source responses to BAD_REQUEST', async () => {
    ssrfSafeFetch.mockResolvedValueOnce(new Response('not found', { status: 404 }));

    await expect(
      createCaller().installSkillFromUrl({
        sourceType: 'url',
        sourceUrl: 'https://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('maps oversized source responses to PAYLOAD_TOO_LARGE', async () => {
    ssrfSafeFetch.mockResolvedValueOnce(
      new Response('oversized', {
        headers: { 'content-length': String(MAX_SKILL_BYTES + 1) },
        status: 200,
      }),
    );

    await expect(
      createCaller().installSkillFromUrl({
        sourceType: 'url',
        sourceUrl: 'https://example.com/SKILL.md',
      }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('updates editable fields while keeping the identifier fixed', async () => {
    await createCaller().updateSkill({
      description: 'Updated description.',
      identifier: 'summarize-text',
      instructions: 'Use the updated workflow.',
    });

    expect(update).toHaveBeenCalledWith(
      'summarize-text',
      expect.objectContaining({
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        description: 'Updated description.',
        instructions: 'Use the updated workflow.',
      }),
    );
  });

  it('reports a missing skill during update', async () => {
    update.mockResolvedValueOnce(undefined);

    await expect(
      createCaller().updateSkill({
        description: 'Updated description.',
        identifier: 'missing-skill',
        instructions: 'Use the updated workflow.',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('maps duplicate edited content to CONFLICT', async () => {
    update.mockRejectedValueOnce({
      code: '23505',
      constraint: 'user_installed_skills_user_hash_unique',
    });

    await expect(
      createCaller().updateSkill({
        description: 'Duplicate description.',
        identifier: 'summarize-text',
        instructions: 'Duplicate instructions.',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
