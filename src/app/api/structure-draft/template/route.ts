import { NextResponse } from 'next/server';
import { allowed, getSession } from '@/server/auth';
import { CORE_STRUCTURE } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { draftTemplate } from '@/server/import/structure-draft';

export const dynamic = 'force-dynamic';

/** The Excel template of a structure draft import (units and positions in one sheet). Administrators only. */
export async function GET() {
  const user = await getSession();
  if (!user || user.role !== 'ADMIN' || !(await allowed(CORE_STRUCTURE, 'VIEW', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const { t } = await getI18n();
  const wb = await draftTemplate(t);
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Structure_Draft_Import_Template.xlsx"',
  } });
}
