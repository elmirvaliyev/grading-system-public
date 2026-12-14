import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { activationPreview } from '@/core/structure-activation';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { activateDraftAction } from '@/app/actions/structure-versions';

export const dynamic = 'force-dynamic';

/**
 * The activation check of a structure draft (docs/11 step E): what changes, for whom, and what blocks it. The
 * approval carries the stamp of exactly this preview; anything that changes meanwhile makes it invalid.
 */
export default async function ActivationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser('ADMIN');
  const { t, tm } = await getI18n();
  const v = await db.structureVersion.findFirst({ where: { id: Number((await params).id) || 0, companyId: user.companyId ?? 1, status: 'DRAFT' } });
  if (!v) notFound();
  const p = await activationPreview(user.companyId ?? 1, v.id);
  const list = (title: string, items: React.ReactNode[], attr: string, tone?: 'red') => (
    <Card title={`${title} (${items.length})`} className="mt-3">
      {items.length ? <ul className={`list-disc space-y-0.5 pl-5 text-sm ${tone === 'red' ? 'text-red-800' : ''}`} data-activation-list={attr}>{items.slice(0, 300)}{items.length > 300 && <li>…</li>}</ul> : <p className="text-sm text-slate-500" data-activation-list={attr}>—</p>}
    </Card>
  );
  const changes = (c: string[]) => (c.length ? ` — ${c.map((x) => t(x)).join(', ')}` : '');

  return (
    <>
      <PageHeader title={t('Activation check')} subtitle={`${p.version.name} · ${t('takes effect on {date}', { date: p.version.effectiveFrom || t('not set') })} · ${t('today: {date}', { date: p.today })}`}>
        <Link href={`/structures/versions/${v.id}`} className="btn">← {t('Back to the draft')}</Link>
      </PageHeader>
      <Notice tone="blue"><span className="block font-medium" data-activation-effect>{t('The new structure and the planned employee transfers will be applied, and the previous structure version will be archived.')}</span>{t('The activation is one transaction: the active version is frozen and archived, the draft becomes the active structure, its codes are tied to the positions and the planned transfers are applied (the old primary assignment ends the day before, the new one starts on the day). Nothing is deleted. It can be run only on its effective date.')}</Notice>
      <div className="flex flex-wrap gap-2 text-sm" data-activation-summary={`blocks:${p.blocks.length},review:${p.grading.review.length}`}>
        <Badge tone={p.blocks.length ? 'red' : 'green'}>{t('blocks')}: {p.blocks.length}</Badge>
        <Badge tone="amber">{t('warnings')}: {p.warnings.length}</Badge>
        <Badge tone="slate">{t('archived: {name}', { name: p.active?.name ?? '—' })}</Badge>
      </div>
      {p.blocks.length > 0 && <Card title={t('What blocks the activation')} className="mt-3"><ul className="list-disc space-y-1 pl-5 text-sm text-red-800" data-activation-blocks>{p.blocks.map((b) => <li key={b}>{tm(b)}</li>)}</ul></Card>}
      {p.warnings.length > 0 && <Card title={t('Warnings')} className="mt-3"><ul className="list-disc space-y-1 pl-5 text-sm text-amber-800">{p.warnings.map((w) => <li key={w}>{tm(w)}</li>)}</ul></Card>}

      <div className="grid gap-x-4 md:grid-cols-2">
        {list(t('New units'), p.units.created.map((u) => <li key={u.rowId}>{u.name} <span className="text-slate-500">({t('under {name}', { name: u.parent })})</span></li>), 'units-new')}
        {list(t('Continuing units'), p.units.continued.map((u) => <li key={u.rowId}>{u.name}{changes(u.changes)}</li>), 'units-kept')}
        {list(t('Units not continued (deactivated, not deleted)'), p.units.abolished.map((u) => <li key={u.id}>{u.code} {u.name}</li>), 'units-ended')}
        {list(t('New positions'), p.positions.created.map((x) => <li key={x.rowId}>{x.pcode} {x.title}</li>), 'positions-new')}
        {list(t('Continuing positions'), p.positions.continued.filter((x) => x.changes.length).map((x) => <li key={x.rowId}>{x.title}{changes(x.changes)}</li>), 'positions-kept')}
        {list(t('Positions not continued (deactivated, not deleted)'), p.positions.abolished.map((x) => <li key={x.id}>{x.pcode} {x.title}</li>), 'positions-ended')}
      </div>
      {list(t('PCODE changes (the old code stays in the history)'), p.pcodeChanges.map((c) => <li key={c.positionId}><span className="font-mono">{c.from}</span> → <span className="font-mono">{c.to}</span> {c.title}</li>), 'pcodes')}
      {list(t('Employee transfers applied'), p.transfers.map((x) => <li key={x.id}>{x.employee} → <span className="font-mono">{x.to}</span></li>), 'transfers')}
      {list(t('Employees who stay on a continued position'), p.staying.map((x, i) => <li key={i}>{x.employee} — {x.position}{x.unitChanges ? ` (${t('the position moves to another unit')})` : ''}</li>), 'staying')}
      {list(t('Additional assignments (not ended)'), p.additional.map((x) => <li key={x.id}>{x.employee} — {x.position}{x.ends ? ` — ${t('the position ends: blocks')}` : ''}</li>), 'additional')}
      {list(t('Curation heads starting on the effective date'), p.curation.starts.map((c, i) => <li key={i}>{c.unit} — {c.head}</li>), 'curation')}
      {list(t('Access grants on units not continued'), p.access.abolished.map((g, i) => <li key={i}>{g.user} — {g.unit}</li>), 'access', 'red')}
      {list(p.grading.period ? t('Assessments of the active grading period "{name}" that will need a review', { name: p.grading.period.name }) : t('Assessments of the active grading period (there is none)'), p.grading.review.map((r) => <li key={r.assessmentId}>{r.pcode} {r.title} — {t(r.reason)}</li>), 'review')}

      <Card title={t('Approve the activation')} className="mt-4">
        {p.blocks.length ? <p className="text-sm text-red-700" data-activation-closed>{t('The activation is not possible while something blocks it.')}</p> : (
          <ActionForm action={activateDraftAction} hidden={{ versionId: v.id, stamp: p.stamp }} className="space-y-3">
            <p className="text-sm text-slate-700">{t('Approve exactly what this page shows. If anything changed since it was loaded, the server refuses and you check again.')}</p>
            {p.grading.review.length > 0 && (
              <label className="flex items-start gap-2 text-sm" data-grading-ack>
                <input type="checkbox" name="gradingAck" required className="mt-1" />
                <span>{t('I understand that {n} assessment(s) of the active grading period are not recalculated now: they are marked for review, their current results do not follow the new structure until they are recalculated.', { n: p.grading.review.length })}</span>
              </label>
            )}
            <SubmitButton className="btn btn-primary">{t('Activate the structure version')}</SubmitButton>
          </ActionForm>
        )}
      </Card>
    </>
  );
}
