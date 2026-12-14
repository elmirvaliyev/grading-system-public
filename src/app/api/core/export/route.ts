import ExcelJS from 'exceljs';
import { NextResponse, type NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { moduleRes, CORE_LOOKUPS } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { employeeWhere } from '@/core/employees';
import { lookupLabel, typeWhere } from '@/core/lookups';
import { audit } from '@/server/audit';

export const dynamic = 'force-dynamic';
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');

/**
 * Core master-data export: ?kind=employees|assignments|units|lookups. Same rules as the screens:
 * Export permission on Core HR, the user's company and organisational scope. The columns match the
 * import templates, so an export can be corrected and imported again.
 */
export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!user || user.role === 'PLATFORM') return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!(await allowed(moduleRes('core'), 'EXPORT'))) return NextResponse.json({ error: 'No export permission' }, { status: 403 });
  const scope = await getScope();
  const companyId = user.companyId ?? 1;
  const { t, locale } = await getI18n();
  const sp = req.nextUrl.searchParams;
  const kind = sp.get('kind') ?? '';
  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, header: string[], rows: (string | number | null)[][]) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(header.map((h) => t(h))).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    rows.forEach((r) => ws.addRow(r));
    header.forEach((_, i) => { ws.getColumn(i + 1).width = 22; });
  };

  if (kind === 'employees') {
    const q = sp.get('q')?.trim();
    const show = sp.get('show');
    const where: Prisma.EmployeeWhereInput = { AND: [employeeWhere(companyId, scope), show === 'all' ? {} : { active: show !== 'inactive' }, q ? { OR: [{ employeeNo: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] } : {}] };
    const rows = await db.employee.findMany({ where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], include: { gender: true, status: true, terminationReason: true, assignments: { where: { status: 'ACTIVE', isPrimary: true }, include: { position: true, employmentType: true } } } });
    sheet(t('Employees'), ['Employee number', 'Last name', 'First name', 'Middle name', 'Birth date', 'Gender', 'E-mail', 'Phone', 'Employee status', 'Hire date', 'Termination date', 'Termination reason', 'Position code (Pcode)', 'Employment type', 'Assignment start date'],
      rows.map((e) => { const a = e.assignments[0]; return [e.employeeNo, e.lastName, e.firstName, e.middleName, day(e.birthDate), lookupLabel(e.gender, locale), e.email, e.phone, lookupLabel(e.status, locale), day(e.hireDate), day(e.terminationDate), lookupLabel(e.terminationReason, locale), a?.position.pcode ?? '', lookupLabel(a?.employmentType, locale), day(a?.startDate)]; }));
  } else if (kind === 'assignments') {
    const rows = await db.employeeAssignment.findMany({ where: { companyId, employee: employeeWhere(companyId, null), ...(scope ? { orgUnitId: { in: [...scope.unitIds] } } : {}) }, orderBy: [{ employeeId: 'asc' }, { startDate: 'asc' }], include: { employee: true, position: true, orgUnit: true, employmentType: true } });
    sheet(t('Assignments'), ['Employee number', 'Name', 'Position code (Pcode)', 'Organisational unit', 'Start date', 'End date', 'Employment type', 'Primary assignment', 'Status'],
      rows.map((a) => [a.employee.employeeNo, a.employee.fullName, a.position.pcode, a.orgUnit.name, day(a.startDate), day(a.endDate), lookupLabel(a.employmentType, locale), a.isPrimary ? t('Yes') : t('No'), a.status === 'ACTIVE' ? t('Current') : t('Ended')]));
  } else if (kind === 'units') {
    const rows = await db.orgUnit.findMany({ where: { companyId, deletedAt: null, ...(scope ? { id: { in: [...scope.unitIds] } } : {}) }, orderBy: [{ level: 'asc' }, { name: 'asc' }], include: { parent: true, unitType: true } });
    sheet(t('Organisational units'), ['Code', 'Name', 'Type', 'Level', 'Parent unit', 'Active'], rows.map((u) => [u.code, u.name, u.type, u.level, u.parent?.name ?? '', u.active ? t('Yes') : t('No')]));
  } else if (kind === 'lookups') {
    // the reference lists have their own right (B4.1), on top of the export right of Core HR
    if (!(await allowed(CORE_LOOKUPS, 'EXPORT', 'core'))) return NextResponse.json({ error: 'No export permission' }, { status: 403 });
    const types = await db.lookupType.findMany({ where: typeWhere(companyId), orderBy: { code: 'asc' }, include: { values: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { parentValue: true } } } });
    sheet(t('Lookup values'), ['List code', 'Value code', 'Label (AZ)', 'Label (EN)', 'Order', 'Active', 'Parent value code'],
      types.flatMap((ty) => ty.values.map((v) => [ty.code, v.code, v.labelAz, v.labelEn, v.sortOrder, v.active ? t('Yes') : t('No'), v.parentValue?.code ?? ''])));
  } else return NextResponse.json({ error: 'Unknown export' }, { status: 400 });

  await audit(user, { action: 'EXPORT', entity: 'Core HR export', entityLabel: kind, companyId });
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="core-${kind}.xlsx"`,
  } });
}
