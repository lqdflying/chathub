import { sha256 } from 'js-sha256';

/** Bind the result to its row so identical outputs across calls have different digests. */
export const createCompactionToolDigest = (id: string, content: string | null) =>
  sha256(JSON.stringify([id, content ?? null]));
