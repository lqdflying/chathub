import { CheckFileHashResult, FileItem, FilePageReference, UploadFileParams } from '@/types/files';

export interface IFileService {
  checkFileHash(hash: string, signal?: AbortSignal): Promise<CheckFileHashResult>;
  createFile(
    file: UploadFileParams,
    knowledgeBaseId?: string,
    signal?: AbortSignal,
  ): Promise<{ id: string; url: string }>;
  getFile(id: string): Promise<FileItem>;
  removeAllFiles(): Promise<any>;
  removeFile(id: string): Promise<{ blockedBy: FilePageReference[] } | void>;
  removeFiles(ids: string[]): Promise<{ blockedBy: FilePageReference[] } | void>;
}
