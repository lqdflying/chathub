import { nanoid } from '../uuid';

export const randomImageName = (
  type: string,
  extension = type.slice('image/'.length).split('+')[0],
) => `image-${nanoid(12)}.${extension}`;

// Browsers often give every pasted screenshot the same name. Chat uses that name
// to match progress updates until the server assigns a file ID.
export const nameImageUpload = (file: File): File => {
  if (!file.type.startsWith('image/')) return file;
  const generic = /^(?:image|blob)(?:\.([\da-z]+))?$/i.exec(file.name);
  if (file.name && !generic) return file;

  return new File([file], randomImageName(file.type, generic?.[1]), {
    lastModified: file.lastModified,
    type: file.type,
  });
};
