import { canEdit, requireAccess } from '@/server/auth';
import { dailyContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { getBranding } from '@/server/branding';
import Link from 'next/link';
import { BrandLogo } from '@/components/brand-logo';
import { logoUrls } from '@/lib/logo';
import { Card, PageHeader } from '@/components/ui';
import { NoActivePeriod, PeriodTag } from '../grading/_parts/period-state';
import { ExportList, ReportTables } from '../grading/_parts/reports';

/** Reports of the ACTIVE period; those of a closed or archived period are in the period archive. */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ v?: string; period?: string }> }) {
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const { ctx, pv, active, missing } = await dailyContext(await searchParams, 'reports');
  if (!pv || !active || !ctx.version) return <NoActivePeriod title={t('Reports & Export')} missing={missing} basePath="/reports" hasActive={!!active} />;
  const branding = await getBranding();

  return (
    <>
      <PageHeader title={t('Reports & Export')} subtitle={ctx.version.name}>
        <PeriodTag period={active} />
        <BrandLogo urls={logoUrls(branding.logos)} tone={branding.logoTone} surface={branding.colors.backgroundColor} alt={t('Logo')} className="max-h-10" />
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-3">
        <ExportList pv={pv} className="xl:col-span-2" />
        <Card title={t('Excel import')}>
          {!canEdit(user.role) ? <p className="text-sm text-slate-500">{t('Import is available to HR users and administrators.')}</p> : (
            <>
              <p className="mb-3 text-sm text-slate-600">{t('Positions, organisational units, headcount and evaluation answers are imported on the Data import page: with column mapping, validation and a preview before anything is saved.')}</p>
              <Link href="/import" className="btn btn-primary">{t('Open Data import')}</Link>
            </>
          )}
        </Card>
      </div>
      <ReportTables pv={pv} scope={scope} />
    </>
  );
}
