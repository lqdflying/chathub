import type { LobeChatDatabase } from '@lobechat/database';
import type { MessageMetadata } from '@lobechat/types';
import { and, asc, eq, like, or, sql } from 'drizzle-orm';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

import { FileModel } from '@/database/models/file';
import { messagePlugins, messages, messagesFiles } from '@/database/schemas';
import { sandboxEnv } from '@/envs/sandbox';
import { FileService } from '@/server/services/file';
import {
  LegacyCodeInterpreterIdentifier,
  SandboxIdentifier,
  isSandboxToolIdentifier,
} from '@/tools/sandbox/const';

const FILE_PAGE_SIZE = 20;
const CONTENT_PAGE_SIZE = 12_000;

const linkedFiles = async (db: LobeChatDatabase, userId: string, topicId: string) => {
  const scope = and(eq(messages.userId, userId), eq(messages.topicId, topicId));
  const links = new Map<string, { messageId: string; source: string }>();
  const uploads = await db
    .select({ fileId: messagesFiles.fileId, messageId: messages.id })
    .from(messages)
    .innerJoin(messagesFiles, eq(messagesFiles.messageId, messages.id))
    .where(and(scope, eq(messagesFiles.userId, userId)))
    .orderBy(asc(messages.messageOrder), asc(messagesFiles.fileId));
  for (const { fileId, messageId } of uploads) links.set(fileId, { messageId, source: 'upload' });

  // Sandbox results store file IDs in the tool body, not in messages_files.
  const identifier = sql<string>`coalesce(${messagePlugins.identifier}, ${messages.tools} -> 0 ->> 'identifier')`;
  const generated = await db
    .select({
      content: messages.content,
      id: messages.id,
      identifier,
      images: sql<MessageMetadata['chatImage']>`${messages.metadata} -> 'chatImage'`,
    })
    .from(messages)
    .leftJoin(
      messagePlugins,
      and(eq(messagePlugins.id, messages.id), eq(messagePlugins.userId, userId)),
    )
    .where(
      and(
        scope,
        eq(messages.role, 'tool'),
        or(
          eq(identifier, LegacyCodeInterpreterIdentifier),
          like(identifier, `${SandboxIdentifier}%`),
          sql`${messages.metadata} -> 'chatImage' is not null`,
        ),
      ),
    )
    .orderBy(asc(messages.messageOrder));
  for (const row of generated) {
    const images = row.images?.items;
    if (Array.isArray(images)) {
      for (const image of images) {
        if (typeof image?.imageId === 'string')
          links.set(image.imageId, { messageId: row.id, source: 'image' });
      }
    }
    if (!isSandboxToolIdentifier(row.identifier) || !row.content) continue;
    try {
      const files = JSON.parse(row.content)?.files;
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        if (typeof file?.fileId === 'string') {
          links.set(file.fileId, { messageId: row.id, source: 'sandbox' });
        }
      }
    } catch {
      // Older sandbox runs may contain plain text only.
    }
  }
  return links;
};

export const listTopicFiles = async (
  db: LobeChatDatabase,
  userId: string,
  topicId: string,
  cursor?: string,
) => {
  const links = await linkedFiles(db, userId, topicId);
  const start = Number(cursor ?? 0);
  const ids = [...links.keys()].slice(start, start + FILE_PAGE_SIZE);
  const records = ids.length ? await new FileModel(db, userId).findByIds(ids) : [];
  const byId = new Map(records.map((file) => [file.id, file]));
  return {
    files: ids.flatMap((fileId) => {
      const file = byId.get(fileId);
      if (!file) return [];
      return [
        { ...links.get(fileId), fileId, fileType: file.fileType, name: file.name, size: file.size },
      ];
    }),
    nextCursor: start + ids.length < links.size ? String(start + ids.length) : undefined,
  };
};

const documentText = async (bytes: Uint8Array, extension: string) => {
  const { loadFile } = await import('@lobechat/file-loaders');
  const dir = await mkdtemp(join(tmpdir(), 'chathub-history-'));
  try {
    const path = join(dir, 'document' + extension);
    await writeFile(path, bytes);
    const doc = await loadFile(path);
    if (doc.metadata.error && !doc.content) throw new Error('Cannot extract file text.');
    return doc.content;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

export const readTopicFile = async (
  db: LobeChatDatabase,
  userId: string,
  args: { cursor?: string; encoding: 'base64' | 'text'; fileId: string; topicId: string },
) => {
  const { fileId, topicId } = args;
  const links = await linkedFiles(db, userId, topicId);
  const file = links.has(fileId) ? await new FileModel(db, userId).findById(fileId) : undefined;
  if (!file) return { error: 'File not found in this topic.' };
  const maxBytes = sandboxEnv.SANDBOX_MAX_FILE_BYTES;
  const tooLarge = { error: 'File exceeds the read limit.', maxBytes };
  if (file.size > maxBytes) return tooLarge;

  let bytes: Uint8Array;
  try {
    bytes = await new FileService(db, userId).getFileByteArray(file.url);
  } catch {
    return { error: 'File contents unavailable.' };
  }
  if (bytes.byteLength > maxBytes) return tooLarge;

  const extension = extname(file.name).toLowerCase();
  const extract = /^\.(pdf|docx?|xlsx?|pptx)$/.test(extension);
  const encoding = args.encoding === 'base64' ? 'base64' : extract ? 'extracted_text' : 'text';
  let text: string;
  try {
    if (encoding === 'base64') text = Buffer.from(bytes).toString('base64');
    else if (extract) text = await documentText(bytes, extension);
    else text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { error: 'Could not read as text. Request base64 for original bytes.' };
  }
  const start = Number(args.cursor ?? 0);
  let end = Math.min(text.length, start + CONTENT_PAGE_SIZE);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return {
    content: text.slice(start, end),
    encoding,
    fileId,
    name: file.name,
    nextCursor: end < text.length ? String(end) : undefined,
  };
};
