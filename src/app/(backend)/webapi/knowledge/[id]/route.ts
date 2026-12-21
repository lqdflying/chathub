import { type NextRequest } from 'next/server';

import { FileModel } from '@/database/models/file';
import { getServerDB } from '@/database/server';
import { createLambdaContext } from '@/libs/trpc/lambda/context';
import { FileService } from '@/server/services/file';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await createLambdaContext(req);
  if (!userId) return new Response(null, { status: 401 });
  const db = await getServerDB();
  const { id } = await params;
  const file = await new FileModel(db, userId).findById(id);
  if (!file) return new Response(null, { status: 404 });
  const service = new FileService(db, userId);
  try {
    const bytes = await service.getFileByteArray(file.url);
    const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(file.fileType);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition':
          (inline ? 'inline' : 'attachment') +
          "; filename*=UTF-8''" +
          encodeURIComponent(file.name),
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'",
        'Content-Type': inline ? file.fileType : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
