import Link from 'next/link';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { listStructureVersions } from '@/core/structure-versions';
import { EditDialog, Field } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { createDraftAction } from '@/app/actions/structure-versions';

export const dynamic = 'force-dynamic';

const TONE = { DRAFT: 'amber', ACTIVE: 'green', ARCHIVED: 'slate', DISCARDED: 'slate' } as const;

/**
 * Structure versions (docs/11-structure-versions-plan.md, step B): the active structure (the live tables) and
 * the drafts of a new one. A draft is prepared by hand or from Excel; it never changes the active structure.
 * Activating a draft, issuing its codes and moving employees are later steps — not available here.
 */
export default async function StructureVersionsPage() {
  const user = await requireUser('ADMIN');
  const { t } = await getI18n();
  const versions = await listStructureVersions(user.companyId ?? 1);
  const open = versions.find((v) => v.status === 'DRAFT');

  return (
    <>
      <PageHeader title={t('Structure versions')} subtitle={t('The active structure and drafts of a new one. A draft changes nothing in the active structure.')}>
        <Link href="/structures" className="btn">← {t('Organisational Structure')}</Link>
        {!open && (
          <EditDialog action={createDraftAction} title={t('New structure draft')} label={t('New draft')} className="btn btn-primary" keepValues>
            <Field label={t('Name')}><input name="name" required className="input" /></Field>
            <Field label={t('Description')}><textarea name="note" rows={3} className="input" /></Field>
            <fieldset className="space-y-1 text-sm">
              <legend className="label">{t('Start from')}</legend>
              <label className="flex items-start gap-2"><input type="radio" name="from" value="ACTIVE" defaultChecked className="mt-1" /><span>{t('A copy of the active structure')}<span className="block text-xs text-slate-500">{t('Every unit and position continues with its ID; change, add or take out what the new structure needs.')}</span></span></label>
              <label className="flex items-start gap-2"><input type="radio" name="from" value="EMPTY" className="mt-1" /><span>{t('Empty')}<span className="block text-xs text-slate-500">{t('Build it by hand or from Excel; existing units and positions continue only where you give their ID.')}</span></span></label>
            </fieldset>
          </EditDialog>
        )}
      </PageHeader>
      <Notice tone="blue">{t('Activating a draft, issuing its codes and moving employees to the new positions are later steps and not available yet. The structure is limited to three levels.')}</Notice>
      <Card pad={false}>
        <table className="tbl" data-structure-versions>
          <thead><tr><th>{t('No.')}</th><th>{t('Name')}</th><th>{t('Status')}</th><th>{t('In force from')}</th><th className="num">{t('Units')}</th><th className="num">{t('Positions')}</th><th>{t('Created')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id} data-version={v.id} data-version-status={v.status}>
                <td>{v.no}</td>
                <td className="font-medium">{v.name}{v.note && <span className="block text-xs font-normal text-slate-500">{v.note}</span>}</td>
                <td><Badge tone={TONE[v.status as keyof typeof TONE] ?? 'slate'}>{t(v.status.toLowerCase())}</Badge></td>
                <td className="text-xs">{v.effectiveFrom ? fmtDate(v.effectiveFrom) : t('unknown')}</td>
                {/* the active version is the live tables: its counts are those of the Organisational Structure page */}
                <td className="num">{v.status === 'ACTIVE' ? '—' : v._count.units}</td>
                <td className="num">{v.status === 'ACTIVE' ? '—' : v._count.positions}</td>
                <td className="whitespace-nowrap text-xs">{fmtDateTime(v.createdAt)} · {v.createdBy}</td>
                <td className="text-right">
                  {v.status === 'ACTIVE' ? <Link href="/structures" className="btn btn-sm">{t('Open')}</Link> : <Link href={`/structures/versions/${v.id}`} className="btn btn-sm">{v.status === 'DRAFT' ? t('Edit') : t('View')}</Link>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
