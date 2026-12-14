import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { allowed, getSession } from '@/server/auth';
import { CORE_STRUCTURE, moduleRes } from '@/platform/permissions';
import { audit } from '@/server/audit';
import { getI18n } from '@/i18n/server';
import { transferTemplate } from '@/core/structure-transfers';

export const dynamic = 'force-dynamic';

/**
 * The employee transfer template of a structure DRAFT (docs/11 step D): the company's employees with their current
 * primary assignment (active ones; inactive ones with ?inactive=1), a planned transfer filled in. It holds employee
 * data, so: Administrator with the EXPORT right on the core module (as the Employees export) and VIEW on core:structure.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user || user.role !== 'ADMIN' || !(await allowed(moduleRes('core'), 'EXPORT')) || !(await allowed(CORE_STRUCTURE, 'VIEW', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const companyId = user.companyId ?? 1;
  const versionId = Number((await params).id) || 0;
  const v = await db.structureVersion.findFirst({ where: { id: versionId, companyId } });
  if (!v) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (v.status !== 'DRAFT') return NextResponse.json({ error: 'Only a draft is prepared here' }, { status: 409 });
  const { t } = await getI18n();
  const inactive = new URL(req.url).searchParams.get('inactive') === '1';
  const { wb, exportId, rows } = await transferTemplate(companyId, v.id, inactive, t);
  // the audit line names the file, not the employees in it
  await audit(user, { action: 'DRAFT_TRANSFER_TEMPLATE', entity: 'Structure draft', entityId: String(v.id), entityLabel: exportId, moduleCode: 'core', companyId, newValueJson: { exportId, rows, inactive } });
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="structure-draft-${v.id}-transfers.xlsx"`,
  } });
}
