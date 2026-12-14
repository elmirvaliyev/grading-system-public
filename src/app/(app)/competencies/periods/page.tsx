import Link from 'next/link';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_PERIODS } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { createPeriodAction } from '@/app/actions/competency-assessment';
import { PeriodBadge } from '../_parts';

export const dynamic = 'force-dynamic';

/** Competency periods (G2.1) — apart from the grading evaluation periods. */
export default async function CompetencyPeriodsPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const mayCreate = await allowed(COMPETENCY_PERIODS, 'CREATE', 'competency');
  const periods = await db.competencyPeriod.findMany({ where: { companyId }, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], include: { modelVersion: { include: { model: true } } } });
  const counts = periods.length ? await db.competencyAssessment.groupBy({ by: ['periodId'], where: { periodId: { in: periods.map((p) => p.id) }, status: { not: 'CANCELLED' } }, _count: { _all: true } }) : [];
  const versions = mayCreate ? await db.competencyModelVersion.findMany({ where: { companyId, status: 'ACTIVE', model: { active: true } }, include: { model: true }, orderBy: { model: { code: 'asc' } } }) : [];
  return (
    <>
      <PageHeader title={t('Competency periods')} subtitle={t('Periods of the competency assessment, apart from the grading periods. The reference date decides the assignment, position and profile of each participant.')}>
        <Link className="btn" href="/competencies/archive">{t('Period archive')}</Link>
        <Link className="btn" href="/competencies/models">{t('Assessment models')}</Link>
        {mayCreate && (
          <EditDialog action={createPeriodAction} title={t('New period')} label={t('New period')} className="btn btn-primary" keepValues>
            {versions.length === 0 ? <p className="text-sm text-slate-600">{t('No active assessment model version: prepare and activate a model first.')}</p> : (
              <>
                <Field label={t('Name')}><input name="name" required className="input" /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('Start')}><input type="date" name="startDate" required className="input" /></Field>
                  <Field label={t('End')}><input type="date" name="endDate" required className="input" /></Field>
                </div>
                <Field label={t('Reference date')} hint={t('Empty = the last day of the period. Inside the period.')}><input type="date" name="referenceDate" className="input" /></Field>
                <Field label={t('Assessment model')}>
                  <select name="modelVersionId" className="input" required>{versions.map((v) => <option key={v.id} value={v.id}>{v.model.code} · {locale === 'az' ? v.model.nameAz : v.model.nameEn} — v{v.no}</option>)}</select>
                </Field>
              </>
            )}
          </EditDialog>
        )}
      </PageHeader>
      <Card pad={false}>
        {periods.length === 0 ? <Empty>{t('No competency period yet.')}</Empty> : (
          <table className="tbl" data-competency-periods>
            <thead><tr><th>{t('Name')}</th><th>{t('Period')}</th><th>{t('Reference date')}</th><th>{t('Model')}</th><th className="num">{t('Participants')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {periods.map((p) => (
                <tr key={p.id} data-competency-period={p.name}>
                  <td><Link href={`/competencies/periods/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.name}</Link></td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(p.startDate)} — {fmtDate(p.endDate)}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(p.referenceDate)}</td>
                  <td className="text-xs">{p.modelVersion.model.code} v{p.modelVersion.no}</td>
                  <td className="num">{counts.find((c) => c.periodId === p.id)?._count._all ?? 0}</td>
                  <td><PeriodBadge status={p.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
