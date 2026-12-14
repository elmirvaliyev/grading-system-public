import Link from 'next/link';
import { db } from '@/server/db';
import { allowed, canEdit as mayEdit, requireAccess } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { EditDialog } from '@/components/action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Card, PageHeader } from '@/components/ui';
import { deleteOrgUnitAction, deletePositionAction, saveOrgUnitAction, toggleOrgUnitAction, togglePositionAction } from '@/app/actions/manage';
import { UnitPositionsDialog } from '@/components/unit-positions-dialog';
import { UnitFields, UnitFieldsProvider } from '@/components/unit-fields';
import { loadRefs } from '@/core/reference-rules';
import { activeStructureVersion } from '@/core/structure-versions';
import { fmtDate } from '@/lib/format';

export default async function StructuresPage() {
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const units = await db.orgUnit.findMany({ where: scope ? { id: { in: [...scope.unitIds] } } : {}, include: { _count: { select: { children: true, positions1: true, positions2: true, positions3: true } } } });
  // structure rights of their own (B1); the server actions check the same
  const [mayCreate, mayChange, mayDelete] = await Promise.all([allowed(CORE_STRUCTURE, 'CREATE', 'core'), allowed(CORE_STRUCTURE, 'EDIT', 'core'), allowed(CORE_STRUCTURE, 'DELETE', 'core')]);
  // the positions of a unit open in a dialog (loaded only then) for whoever may see positions
  const seePositions = await allowed(CORE_POSITIONS, 'VIEW', 'core');
  const canCreate = mayEdit(user.role) && mayCreate, canEdit = mayEdit(user.role) && mayChange, canDelete = mayEdit(user.role) && mayDelete;
  // a restricted user's tree starts at their granted units, whose parents are outside the scope
  const visible = new Set(units.map((u) => u.id));
  // the company's unit types (B4.1: chosen from this list, never typed in)
  const types = await loadRefs(db, 'unitType', user.companyId ?? 1);
  // the structure version this live tree is (docs/11, step A) — read only
  const version = await activeStructureVersion(user.companyId ?? 1);
  // tree order: each unit followed by its children
  const ordered: { u: (typeof units)[number]; depth: number }[] = [];
  const walk = (parentId: number | null, depth: number) => {
    units.filter((u) => u.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name, 'az') || a.type.localeCompare(b.type)).forEach((u) => {
      ordered.push({ u, depth });
      walk(u.id, depth + 1);
    });
  };
  for (const root of units.filter((u) => u.parentId === null || !visible.has(u.parentId)).sort((a, b) => a.name.localeCompare(b.name, 'az'))) {
    ordered.push({ u: root, depth: 0 });
    walk(root.id, 1);
  }
  const count = (u: (typeof units)[number]) => u._count.positions1 + u._count.positions2 + u._count.positions3;
  const label = (u: { name: string; type: string; level: number }) => `${'· '.repeat(u.level - 1)}${u.name || '—'} (${u.type || '—'})`;

  // the form's option lists once for the page (src/components/unit-fields.tsx), the unit values per row
  const parents = ordered.filter(({ u: p }) => p.level < 3).map(({ u: p }) => ({ id: p.id, level: p.level, label: label(p) }));
  const values = (u: (typeof units)[number]) => ({ id: u.id, code: u.code, name: u.name, nameEn: u.nameEn, type: u.type, level: u.level, parentId: u.parentId, active: u.active, unitTypeId: u.unitTypeId, positions: count(u) });

  return (
    <UnitFieldsProvider types={types} parents={parents}>
      <PageHeader title={t('Organisational Structure')} subtitle={t('{n} units in up to three levels', { n: units.length })}>
        {user.role === 'ADMIN' && <Link href="/structures/curation" className="btn">{t('Curation')}</Link>}
        {user.role === 'ADMIN' && <Link href="/structures/coding" className="btn">{t('Structure coding')}</Link>}
        {user.role === 'ADMIN' && <Link href="/structures/versions" className="btn">{t('Structure versions')}</Link>}
        <Link href="/structures/archive" className="btn">{t('Structure archive')}</Link>
        {canCreate && <EditDialog action={saveOrgUnitAction} title={t('Add unit')} label={t('Add')} className="btn btn-primary" keepValues><UnitFields /></EditDialog>}
      </PageHeader>
      {version && (
        <p className="mb-3 text-xs text-slate-600" data-structure-version={version.id}>
          {t('Structure version:')} <span className="font-medium text-slate-900">{version.name}</span>
          {' · '}{t('in force from: {date}', { date: version.effectiveFrom ? fmtDate(version.effectiveFrom) : t('unknown') })}
          {version.migrated && version.migratedAt && <>{' · '}{t('migrated on {date} — the state at the migration, not a reconstructed history', { date: fmtDate(version.migratedAt) })}</>}
        </p>
      )}
      <Card pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Unit')}</th><th>{t('Code')}</th><th>{t('Type')}</th><th className="num">{t('Level')}</th><th className="num">{t('Positions')}</th><th className="num">{t('Sub-units')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {ordered.map(({ u, depth }) => (
              <tr key={u.id}>
                <td style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }} className={depth === 0 ? 'font-medium' : ''}>{seePositions ? <UnitPositionsDialog unitId={u.id} name={u.name || t('(no name)')} toggleAction={togglePositionAction} deleteAction={deletePositionAction} /> : u.name || <span className="text-slate-400">({t('no name')})</span>}</td>
                <td className="font-mono text-xs text-slate-500">{u.code}</td>
                <td className="text-xs">{u.type}</td>
                <td className="num">{u.level}</td>
                <td className="num">{count(u)}</td>
                <td className="num">{u._count.children}</td>
                <td><ActiveBadge active={u.active} /></td>
                <td className="whitespace-nowrap text-right">
                  {(canEdit || canDelete) && (
                    <span className="inline-flex gap-1">
                      {canEdit && <EditDialog action={saveOrgUnitAction} hidden={{ id: u.id }} title={t('Edit — {name}', { name: u.name })} label={t('Edit')} keepValues><UnitFields unit={values(u)} /></EditDialog>}
                      {canEdit && <ToggleActive action={toggleOrgUnitAction} hidden={{ id: u.id }} active={u.active} what={u.name} effect={t('Inactive units are not offered for new positions; existing positions keep them.')} />}
                      {canDelete && <DeleteButton action={deleteOrgUnitAction} hidden={{ id: u.id }} what={u.name}
                        note={count(u) || u._count.children ? t('Positions or sub-units belong to this unit, so the system will refuse; deactivate it instead.') : undefined} />}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </UnitFieldsProvider>
  );
}
