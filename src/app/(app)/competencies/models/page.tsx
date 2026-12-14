import Link from 'next/link';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_MODELS } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { createModelAction } from '@/app/actions/competency-assessment';

export const dynamic = 'force-dynamic';

/** Competency assessment models (G2.1): the rules live in versions; a version a period has used keeps its rules. */
export default async function ModelsPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const mayCreate = await allowed(COMPETENCY_MODELS, 'CREATE', 'competency');
  const models = await db.competencyModel.findMany({ where: { companyId: user.companyId ?? 1 }, orderBy: { code: 'asc' }, include: { versions: { orderBy: { no: 'desc' }, include: { _count: { select: { periods: true } } } } } });
  return (
    <>
      <PageHeader title={t('Assessment models')} subtitle={t('How a competency assessment is run: who rates, whether competencies are weighted, what is required before submitting. A version used by a period keeps its rules.')}>
        <Link className="btn" href="/competencies/periods">{t('Competency periods')}</Link>
        {mayCreate && (
          <EditDialog action={createModelAction} title={t('New model')} label={t('New model')} className="btn btn-primary" keepValues>
            <Field label={t('Code')} hint={t('Capital letters, digits, "_", "." or "-"; fixed once saved.')}><input name="code" required className="input font-mono" /></Field>
            <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
            <Field label={t('Description (AZ)')}><textarea name="descriptionAz" rows={2} className="input" /></Field>
            <Field label={t('Description (EN)')}><textarea name="descriptionEn" rows={2} className="input" /></Field>
          </EditDialog>
        )}
      </PageHeader>
      <Card pad={false}>
        {models.length === 0 ? <Empty>{t('No assessment model yet.')}</Empty> : (
          <table className="tbl" data-models>
            <thead><tr><th>{t('Code')}</th><th>{t('Name')}</th><th>{t('Version in use')}</th><th>{t('Weights')}</th><th>{t('Draft version')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {models.map((m) => {
                const a = m.versions.find((v) => v.status === 'ACTIVE'), d = m.versions.find((v) => v.status === 'DRAFT');
                return (
                  <tr key={m.id} data-model={m.code}>
                    <td className="font-mono text-xs"><Link href={`/competencies/models/${m.id}`} className="text-brand-700 hover:underline">{m.code}</Link></td>
                    <td><Link href={`/competencies/models/${m.id}`} className="font-medium text-brand-700 hover:underline">{locale === 'az' ? m.nameAz : m.nameEn}</Link></td>
                    <td>{a ? <>v{a.no} {a.lockedAt && <Badge>{t('used by a period — locked')}</Badge>}</> : '—'}</td>
                    <td className="text-xs">{a ? (a.weighted ? t('weighted') : t('equal weights')) : '—'}</td>
                    <td>{d ? <Badge tone="amber">v{d.no}</Badge> : '—'}</td>
                    <td><ActiveBadge active={m.active} /></td>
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
