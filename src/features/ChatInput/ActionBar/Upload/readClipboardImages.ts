import { randomImageName } from '@/utils/client/imageUploadName';

export const readClipboardImages = async (): Promise<File[]> => {
  const items = await navigator.clipboard.read();
  const files: File[] = [];

  for (const item of items) {
    const type = item.types.find((type) => type.startsWith('image/'));
    if (!type) continue;

    const blob = await item.getType(type);
    files.push(new File([blob], randomImageName(type), { type }));
  }

  return files;
};
