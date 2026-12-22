import { expect, it, vi } from 'vitest';

import { ServerSkillService } from './server';

const query = vi.hoisted(() =>
  vi.fn(async ({ identifiers }: { identifiers: string[] }) =>
    identifiers.map((identifier) => ({ identifier })),
  ),
);
vi.mock('@/libs/trpc/client', () => ({ lambdaClient: { skill: { resolveSkills: { query } } } }));

it('resolves every requested skill once across URL-sized batches', async () => {
  const ids = Array.from({ length: 55 }, (_, i) => String(i).padStart(64, 'a'));
  const records = await new ServerSkillService().resolveSkills([...ids, ...ids]);
  expect(query.mock.calls.length).toBeGreaterThan(1);
  expect(records.map((record) => record.identifier)).toEqual(ids);
});
