import { createHmac } from 'node:crypto';

import { createCompactionFingerprint } from '@/helpers/contextCompaction';
import { isServerExecutedToolMessage } from '@/tools/serverToolStatus';

type StoredRow = Parameters<typeof isServerExecutedToolMessage>[0] & {
  content: string | null;
  id: string;
  role: string;
};

export const createHiddenToolDigest = ({ content, id }: StoredRow) => {
  const key = process.env.KEY_VAULTS_SECRET;
  if (!key?.trim()) return null;

  return createHmac('sha256', key)
    .update('chathub:compaction-tool\0')
    .update(JSON.stringify([id, content ?? null]))
    .digest('hex');
};

/** Recompute from authoritative rows, ignoring any digest on the input. */
export const createStoredCompactionFingerprint = ({
  cursorId,
  messages,
  summary,
}: {
  cursorId?: string;
  messages: StoredRow[];
  summary?: string;
}) => {
  const rows = messages.map((row) => ({
    compactionToolDigest:
      row.role === 'tool' && isServerExecutedToolMessage(row) ? createHiddenToolDigest(row) : undefined,
    content: row.content,
    id: row.id,
    role: row.role,
  }));
  if (rows.some((row) => row.compactionToolDigest === null)) return undefined;
  return createCompactionFingerprint({ cursorId, messages: rows, summary });
};
