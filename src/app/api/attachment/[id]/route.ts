import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { entityRes } from '@/platform/permissions';
import { recordInScope } from '@/platform/entities';

/** Downloads a file attached to a record: the viewer needs VIEW on the entity and the record must be inside their scope. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const file = await db.attachment.findUnique({ where: { id: Number((await params).id) || 0 }, include: { record: { include: { entity: { include: { module: true } } } } } });
  if (!file) return new NextResponse(null, { status: 404 });
  const entity = file.record.entity;
  if (!(await allowed(entityRes(entity.code), 'VIEW', entity.module?.code)) || !recordInScope(entity, await getScope(), file.record)) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(Buffer.from(file.data, 'base64')), {
    headers: {
      'Content-Type': 'application/octet-stream', // always a download, never rendered by the browser
      'Content-Disposition': `attachment; filename="${encodeURIComponent(file.name)}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
