export const readClipboardImages = async (): Promise<File[]> => {
  const items = await navigator.clipboard.read();
  const now = Date.now();
  const files: File[] = [];

  for (const [index, item] of items.entries()) {
    const type = item.types.find((type) => type.startsWith('image/'));
    if (!type) continue;

    const blob = await item.getType(type);
    const extension = type.slice('image/'.length).split('+')[0];
    // the chat upload list keys entries by file name, so each pasted image needs its own
    files.push(new File([blob], `clipboard-${now}-${index}.${extension}`, { type }));
  }

  return files;
};
