import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { useFileStore } from '@/store/file';
import { attachmentRoot } from '@/tools/knowledge/model';
import { nameImageUpload } from '@/utils/client/imageUploadName';

export async function uploadAttachment(source: File) {
  const file = nameImageUpload(source);
  const upload = await useFileStore.getState().uploadWithProgress({ file });
  if (!upload) throw new Error('Upload interrupted');
  return { fileType: file.type, id: upload.id, name: file.name };
}

const safeName = (name: string) => name.replaceAll(/[^\p{L}\p{N}_. -]/gu, '_').replace(/^\.+/, '_');
export async function exportPage(
  title: string,
  source: string,
  files: { id: string; name: string }[],
  bundle: boolean,
) {
  let markdown = source;
  const entries: Record<string, Uint8Array> = {};
  const name = safeName(title) || 'page';
  if (bundle)
    for (const file of files) {
      const res = await fetch(attachmentRoot + file.id);
      if (!res.ok) throw new Error('Attachment unavailable');
      const path = 'attachments/' + file.id + '-' + safeName(file.name).replaceAll(' ', '_');
      entries[path] = new Uint8Array(await res.arrayBuffer());
      markdown = markdown.replaceAll('(' + attachmentRoot + file.id + ')', '(' + path + ')');
    }
  entries[name + '.md'] = strToU8(markdown);
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bundle ? zipSync(entries) : entries[name + '.md'])], {
      type: bundle ? 'application/zip' : 'text/markdown',
    }),
  );
  const link = document.createElement('a');
  link.download = name + (bundle ? '.zip' : '.md');
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importPage(file: File) {
  if (!/\.zip$/i.test(file.name))
    return { markdown: await file.text(), title: file.name.replace(/\.md$/i, '') };
  let size = 0;
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => {
      size += entry.originalSize;
      if (
        size > 128 * 1024 * 1024 ||
        entry.name.split('/').includes('..') ||
        !/^(?:attachments\/[^/]+|[^/]+\.md)$/i.test(entry.name)
      )
        throw new Error('Invalid bundle');
      return true;
    },
  });
  const documents = Object.keys(entries).filter((key) => !key.includes('/'));
  if (documents.length !== 1) throw new Error('Expected one page');
  const document = documents[0];
  let markdown = strFromU8(entries[document]);
  for (const [path, data] of Object.entries(entries)) {
    if (!path.startsWith('attachments/') || !markdown.includes('(' + path + ')')) continue;
    const name = path.split('/')[1];
    const { fileTypeFromBuffer } = await import('file-type');
    const type = await fileTypeFromBuffer(data);
    const mime = type?.mime ?? 'text/plain';
    const saved = await uploadAttachment(new File([new Uint8Array(data)], name, { type: mime }));
    markdown = markdown.replaceAll('(' + path + ')', '(' + attachmentRoot + saved.id + ')');
  }
  return { markdown, title: document.slice(0, -3) };
}
