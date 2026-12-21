import { z } from 'zod';

export const LibraryId = 'library';
export const KnowledgeIdentifier = 'lobe-knowledge-base';
export const attachmentRoot = '/webapi/knowledge/';
export const pageRoot = '/knowledge/pages/';
export const notebookRoot = '/knowledge/notebooks/';
export const knowledgeScope = z.object({
  automatic: z.boolean(),
  notebooks: z.array(z.string().min(1)),
});
export type KnowledgeScope = z.infer<typeof knowledgeScope>;

export const pageInput = z
  .object({
    deleted: z.boolean().default(false),
    id: z.string().min(1).optional(),
    markdown: z.string(),
    notebook: z.string().min(1),
    parentId: z.string().min(1).nullable(),
    revision: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(512),
  })
  .strict();
export type PageInput = z.infer<typeof pageInput>;

export const attachmentMarkdown = (file: { fileType: string; id: string; name: string }) => {
  const label = file.name.replaceAll(/[\n\r[\\\]]/g, ' ');
  const prefix = /^image\/(png|jpeg|webp|gif)$/i.test(file.fileType) ? '!' : '';
  return `${prefix}[${label}](${attachmentRoot}${file.id})`;
};
