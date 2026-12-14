import { NextResponse } from 'next/server';
import { allowed, getSession } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { importRes, isImportType, templateWorkbook, TEMPLATE_FILES } from '@/server/import/engine';

export const dynamic = 'force-dynamic';

/** Template of one import type: column titles (required ones in red), an example sheet and notes. */
export async function GET(req: Request) {
  const user = await getSession();
  const type = new URL(req.url).searchParams.get('type');
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !isImportType(type)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  if (!(await allowed(moduleRes('import'), 'VIEW')) || !(await allowed(importRes(type), 'VIEW', 'import'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const { t } = await getI18n();
  try {
    const wb = await templateWorkbook(type, t);
    return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${TEMPLATE_FILES[type]}"`,
    } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
}
