import Link from 'next/link';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_SCALES } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { createScaleAction } from '@/app/actions/competencies';

export const dynamic = 'force-dynamic';

/** The rating scales of the company (stage G1). The levels of a scale live in versions; a version in use is locked. */
export default async function ScalesPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const mayCreate = await allowed(COMPETENCY_SCALES, 'CREATE', 'competency');
  const scales = await db.competencyScale.findMany({ where: { companyId }, orderBy: [{ isSystem: 'desc' }, { code: 'asc' }], include: { versions: { include: { _count: { select: { levels: true } } }, orderBy: { no: 'desc' } }, _count: { select: { competencies: true } } } });
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  return (
    <>
      <PageHeader title={t('Rating scales')} subtitle={t('Each level has a name, a score and an explanation. A scale version that a profile uses is locked; a change is made as a new version, so earlier profiles keep their levels.')}>
        <Link className="btn" href="/competencies">{t('Competency library')}</Link>
        {mayCreate && (
          <EditDialog action={createScaleAction} title={t('New scale')} label={t('New scale')} className="btn btn-primary" keepValues>
            <Field label={t('Code')} hint={t('Capital letters, digits, "_", "." or "-"; fixed once saved.')}><input name="code" required className="input font-mono" /></Field>
            <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
            <Field label={t('Description (AZ)')}><textarea name="descriptionAz" rows={2} className="input" /></Field>
            <Field label={t('Description (EN)')}><textarea name="descriptionEn" rows={2} className="input" /></Field>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="standardLevels" defaultChecked className="mt-1" /> <span>{t('Start with the five standard levels (1–5) and their explanations, to edit')}</span></label>
          </EditDialog>
        )}
      </PageHeader>
      <Card pad={false}>
        {scales.length === 0 ? <Empty>{t('No scales yet.')}</Empty> : (
          <table className="tbl" data-scales>
            <thead><tr><th>{t('Code')}</th><th>{t('Name')}</th><th>{t('Version in use')}</th><th className="num">{t('Levels')}</th><th>{t('Draft version')}</th><th className="num">{t('Competencies')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {scales.map((s) => {
                const active = s.versions.find((v) => v.status === 'ACTIVE'), draft = s.versions.find((v) => v.status === 'DRAFT');
                return (
                  <tr key={s.id} data-scale={s.code}>
                    <td className="font-mono text-xs"><Link href={`/competencies/scales/${s.id}`} className="text-brand-700 hover:underline">{s.code}</Link></td>
                    <td><Link href={`/competencies/scales/${s.id}`} className="font-medium text-brand-700 hover:underline">{name(s)}</Link>{s.isSystem && <span className="ml-2"><Badge tone="blue">{t('System')}</Badge></span>}</td>
                    <td>{active ? <>v{active.no} {active.lockedAt ? <Badge>{t('in use — locked')}</Badge> : <Badge tone="green">{t('editable')}</Badge>}</> : '—'}</td>
                    <td className="num">{active?._count.levels ?? '—'}</td>
                    <td>{draft ? <Badge tone="amber">v{draft.no}</Badge> : '—'}</td>
                    <td className="num">{s._count.competencies}</td>
                    <td><ActiveBadge active={s.active} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
