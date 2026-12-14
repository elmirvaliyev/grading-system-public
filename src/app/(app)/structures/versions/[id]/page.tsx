import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { draftOverview, draftRevision, MAX_LEVEL } from '@/core/structure-drafts';
import { codePreview, exportRows } from '@/core/structure-draft-codes';
import { planTransferImport, transferSummary, TRANSFER_FIELDS, TRANSFER_IMPORT_TYPE } from '@/core/structure-transfers';
import { SearchSelect } from '@/components/search-select';
import { allowed } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { DRAFT_FIELDS, DRAFT_IMPORT_TYPE, planDraftImport } from '@/server/import/structure-draft';
import type { Sheet } from '@/server/import/engine';
import { ActionButton, ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { Badge, Card, Empty, Notice, PageHeader, Tabs } from '@/components/ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import {
  cancelDraftImportAction, cancelTransferAction, cancelTransferImportAction, commitDraftImportAction, commitTransferImportAction, discardDraftAction, issueDraftCodesAction,
  remapTransferImportAction, saveTransferAction, uploadTransferImportAction, remapDraftImportAction, removeRowAction, resolveStaleAction, restoreLiveAction,
  updateDraftInfoAction, uploadDraftImportAction,
} from '@/app/actions/structure-versions';

export const dynamic = 'force-dynamic';

const TABS: [string, string][] = [['units', 'Units'], ['positions', 'Positions'], ['codes', 'Codes'], ['transfers', 'Employee transfers'], ['changes', 'Changes'], ['import', 'Excel import'], ['blocks', 'Activation blocks']];
const CODE_TONE = { VALID: 'green', TO_ISSUE: 'amber', STALE: 'red', BLOCKED: 'red' } as const;
const CODE_LABEL = { VALID: 'fixed', TO_ISSUE: 'not issued', STALE: 'out of date', BLOCKED: 'blocked' } as const;
const PAGE = 50;
const TONE = { DRAFT: 'amber', ACTIVE: 'green', ARCHIVED: 'slate', DISCARDED: 'slate' } as const;

/**
 * One structure draft (docs/11 step B): its units and positions, what differs from the active structure, the
 * Excel import, and what would block an activation. Only a DRAFT can be changed; other versions are read only.
 */
export default async function StructureDraftPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; q?: string; page?: string; run?: string }> }) {
  const user = await requireUser('ADMIN');
  const { t, tm } = await getI18n();
  const companyId = user.companyId ?? 1;
  const id = Number((await params).id) || 0;
  const sp = await searchParams;
  const v = await db.structureVersion.findFirst({ where: { id, companyId } });
  if (!v || v.status === 'ACTIVE') notFound();
  const editable = v.status === 'DRAFT';
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : 'units';
  const base = `/structures/versions/${v.id}`;
  const hidden = { versionId: v.id };
  const overview = await draftOverview(companyId, v.id);
  const units = await db.unitVersion.findMany({ where: { versionId: v.id }, include: { segment: true, _count: { select: { homePositions: true } } } });
  const unitLabel = new Map(units.map((u) => [u.id, u.name]));
  // the codes: preview (reserves nothing) apart from the fixed codes issued in a transaction
  // computed only on the tabs that show it (it reads the counters, ledgers and curation: most of the page's queries)
  const codes = tab === 'positions' || tab === 'codes' ? await codePreview(companyId, v.id) : null;
  const codeOf = new Map((codes?.positions ?? []).map((l) => [l.rowId, l]));

  // tree order: each unit followed by its children
  const ordered: (typeof units)[number][] = [];
  const walk = (parent: number | null) => units.filter((u) => u.parentRowId === parent).sort((a, b) => a.name.localeCompare(b.name, 'az')).forEach((u) => { ordered.push(u); walk(u.id); });
  walk(null);
  const pathOf = (rowId: number | null) => { const out: string[] = []; for (let r = units.find((u) => u.id === rowId); r; r = units.find((u) => u.id === r!.parentRowId)) out.unshift(r.name); return out.join(' › '); };
  const identity = (stable: number | null, code: string | null, basis: string) => stable !== null
    ? <Badge tone="green">{t('continues {code}', { code: code ?? `#${stable}` })}{basis === 'ADMIN' ? ` · ${t('chosen')}` : ''}</Badge>
    : <Badge tone="amber">{t('new')}</Badge>;

  return (
    <>
      <PageHeader title={v.name} subtitle={`${t('Structure version')} ${v.no} · ${t('effective date: {date}', { date: v.effectiveFrom ? fmtDate(v.effectiveFrom) : t('not set') })} · ${t('created {at}', { at: fmtDateTime(v.createdAt) })} · ${v.createdBy}`}>
        <Badge tone={TONE[v.status as keyof typeof TONE] ?? 'slate'}>{t(v.status.toLowerCase())}</Badge>
        <Link href="/structures/versions" className="btn">← {t('Structure versions')}</Link>
        {editable && <Link href={`${base}/activate`} className="btn btn-primary" data-activation-link>{t('Activation check')}</Link>}
        {editable && (
          <>
            <EditDialog action={updateDraftInfoAction} hidden={hidden} title={t('Draft name and description')} label={t('Rename')} keepValues>
              <Field label={t('Name')}><input name="name" required defaultValue={v.name} className="input" /></Field>
              <Field label={t('Description')}><textarea name="note" rows={3} defaultValue={v.note ?? ''} className="input" /></Field>
              <Field label={t('Effective date')} hint={t('The curation heads (KK) of the codes are those of this date. Changing it can put issued codes out of date; the Codes tab shows it.')}><input type="date" name="effectiveFrom" defaultValue={v.effectiveFrom ? v.effectiveFrom.toISOString().slice(0, 10) : ''} className="input" /></Field>
            </EditDialog>
            <EditDialog action={discardDraftAction} hidden={hidden} title={t('Discard the draft')} label={t('Discard')} keepValues>
              <p className="text-sm text-slate-600">{t('Nothing of the draft is applied. It stays readable, and it cannot be changed again.')}</p>
              <Field label={t('Reason')}><input name="reason" required className="input" /></Field>
            </EditDialog>
          </>
        )}
      </PageHeader>
      {v.note && <p className="mb-3 text-sm text-slate-600">{v.note}</p>}
      {v.status === 'DISCARDED' && <Notice><span data-discarded>{t('Discarded on {at} by {who}: {reason}', { at: fmtDateTime(v.discardedAt!), who: v.discardedBy ?? '', reason: v.discardReason ?? '' })}</span></Notice>}
      {editable && overview.stale.length > 0 && (
        <Notice><span data-stale={overview.stale.length}>{t('The active structure changed after this draft was made ({n} records). Nothing was copied into the draft — decide on each change.', { n: overview.stale.length })}</span> <Link className="underline" href={`${base}?tab=changes`}>{t('Changes')}</Link></Notice>
      )}
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-slate-600" data-draft-counts>
        <span>{t('Units: {a} continuing, {b} new', { a: overview.counts.unitsContinuing, b: overview.counts.unitsNew })}</span>
        <span>{t('Positions: {a} continuing, {b} new', { a: overview.counts.positionsContinuing, b: overview.counts.positionsNew })}</span>
        <span>{t('Not continued: {a} units, {b} positions', { a: overview.notContinuedUnits.length, b: overview.notContinuedPositions.length })}</span>
      </div>
      <Tabs tabs={TABS} current={tab} basePath={base} />

      {tab === 'units' && (
        <Card pad={false} title={t('Units of the draft')} action={editable ? <Link href={`${base}/unit/new`} className="btn btn-sm btn-primary">{t('Add unit')}</Link> : undefined}>
          {ordered.length === 0 ? <Empty>{t('The draft has no units yet. Add them, or import them from Excel.')}</Empty> : (
            <table className="tbl" data-draft-units>
              <thead><tr><th>{t('Unit')}</th><th>{t('Code')}</th><th>{t('Type')}</th><th>{t('Coding level')}</th><th className="num">{t('Level')}</th><th className="num">{t('Positions')}</th><th>{t('Identity')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
              <tbody>
                {ordered.map((u) => (
                  <tr key={u.id} data-draft-unit={u.id}>
                    <td><span style={{ paddingLeft: `${(u.level - 1) * 1.25}rem` }} className="font-medium">{u.name}</span>{u.externalRef && <span className="block text-xs text-slate-500" style={{ paddingLeft: `${(u.level - 1) * 1.25}rem` }}>{t('key')}: {u.externalRef}</span>}</td>
                    <td className="font-mono text-xs">{u.code ?? '—'}</td>
                    <td className="text-xs">{u.type}</td>
                    <td className="text-xs">{u.segment ? `${u.segment.nameAz}${u.segmentCode ? ` · ${u.segmentCode}` : ` · ${t('code later')}`}` : t('not set')}</td>
                    <td className="num">{u.level}</td>
                    <td className="num">{u._count.homePositions}</td>
                    <td>{identity(u.orgUnitId, u.code, u.matchBasis)}</td>
                    <td className="whitespace-nowrap text-right">{editable && <span className="inline-flex gap-1">
                      <Link href={`${base}/unit/${u.id}`} className="btn btn-sm">{t('Edit')}</Link>
                      <ConfirmButton action={removeRowAction} hidden={{ ...hidden, kind: 'unit', row: u.id }} confirmLabel={t('Take out')}
                        message={u.orgUnitId !== null ? t('Take "{name}" out of the draft? The existing unit will not be continued in the new version (nothing changes in the active structure).', { name: u.name }) : t('Take "{name}" out of the draft?', { name: u.name })}>{t('Take out')}</ConfirmButton>
                    </span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {tab === 'positions' && await (async () => {
        const q = (sp.q ?? '').trim();
        const where = { versionId: v.id, ...(q ? { OR: [{ title: { contains: q, mode: 'insensitive' as const } }, { pcode: { contains: q, mode: 'insensitive' as const } }, { externalRef: { contains: q, mode: 'insensitive' as const } }] } : {}) };
        const total = await db.positionVersion.count({ where });
        const pages = Math.max(1, Math.ceil(total / PAGE));
        const current = Math.min(Math.max(1, Number(sp.page) || 1), pages);
        const rows = await db.positionVersion.findMany({ where, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], skip: (current - 1) * PAGE, take: PAGE, include: { reportsTo: { select: { title: true, pcode: true } } } });
        const link = (p: number) => `${base}?${new URLSearchParams({ tab: 'positions', ...(q ? { q } : {}), page: String(p) })}`;
        return (
          <Card pad={false} title={t('Positions of the draft')} action={editable ? <Link href={`${base}/position/new`} className="btn btn-sm btn-primary">{t('Add position')}</Link> : undefined}>
            <form className="flex gap-2 border-b border-slate-100 p-3"><input type="hidden" name="tab" value="positions" /><input name="q" defaultValue={q} className="input w-64" placeholder={t('Title, Pcode or key')} /><button className="btn">{t('Search')}</button></form>
            {rows.length === 0 ? <Empty>{t('No positions.')}</Empty> : (
              <table className="tbl" data-draft-positions>
                <thead><tr><th className="num">{t('Order')}</th><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Structure')}</th><th className="num">{t('Headcount')}</th><th>{t('Reports to')}</th><th>{t('Identity')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id} data-draft-position={p.id}>
                      <td className="num text-slate-500">{p.rowNo ?? ''}</td>
                      <td className="whitespace-nowrap font-mono text-xs">{p.pcode ?? <span className="text-slate-400">{t('given later')}</span>}{codeOf.get(p.id) && <span className="ml-1 font-sans"><Badge tone={CODE_TONE[codeOf.get(p.id)!.state]}>{t(CODE_LABEL[codeOf.get(p.id)!.state])}</Badge></span>}</td>
                      <td className="font-medium">{p.title}{p.externalRef && <span className="block text-xs font-normal text-slate-500">{t('key')}: {p.externalRef}</span>}</td>
                      <td className="text-xs text-slate-600">{pathOf(p.unitRowId)}</td>
                      <td className="num">{p.headcount}</td>
                      <td className="text-xs">{p.reportsTo ? `${p.reportsTo.pcode ?? ''} ${p.reportsTo.title}`.trim() : '—'}</td>
                      <td>{identity(p.positionId, p.positionId !== null ? p.pcode : null, p.matchBasis)}</td>
                      <td className="whitespace-nowrap text-right">{editable && <span className="inline-flex gap-1">
                        <Link href={`${base}/position/${p.id}`} className="btn btn-sm">{t('Edit')}</Link>
                        <ConfirmButton action={removeRowAction} hidden={{ ...hidden, kind: 'position', row: p.id }} confirmLabel={t('Take out')}
                          message={p.positionId !== null ? t('Take "{name}" out of the draft? The existing position will not be continued in the new version (nothing changes in the active structure).', { name: p.title }) : t('Take "{name}" out of the draft?', { name: p.title })}>{t('Take out')}</ConfirmButton>
                      </span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {pages > 1 && <div className="flex items-center gap-2 p-3 text-sm">{current > 1 && <Link className="btn btn-sm" href={link(current - 1)}>← {t('Previous')}</Link>}<span>{t('Page {p} of {n}', { p: current, n: pages })}</span>{current < pages && <Link className="btn btn-sm" href={link(current + 1)}>{t('Next')} →</Link>}</div>}
          </Card>
        );
      })()}

      {tab === 'codes' && codes && await (async () => {
        const mayExport = await allowed(CORE_POSITIONS, 'EXPORT', 'core');
        const ex = await exportRows(companyId, v.id);
        const last = await db.auditLog.findFirst({ where: { action: 'DRAFT_EXPORT', entity: 'Structure draft', entityId: String(v.id), companyId }, orderBy: { id: 'desc' } });
        const lastStamp = last?.newValueJson ? (last.newValueJson as { stamp?: string }).stamp : undefined;
        const valid = codes.positions.filter((l) => l.state === 'VALID').length;
        return (
          <div className="space-y-4">
            <Notice tone="blue">{t('A preview reserves nothing and can change. "Issue codes" takes fixed codes in one transaction from the same counters as the active structure; only those are exported for matching employees. The active positions keep their PCODE until an activation (a later step).')}</Notice>
            <div className="flex flex-wrap items-center gap-2" data-codes-summary={`valid:${valid},open:${codes.toIssue},blocks:${codes.blocks.length}`}>
              <Badge tone="green">{t('fixed')}: {valid}</Badge>
              <Badge tone="amber">{t('to issue')}: {codes.toIssue}</Badge>
              <Badge tone="red">{t('blocks')}: {codes.blocks.length}</Badge>
              {editable && codes.blocks.length === 0 && codes.toIssue > 0 && (
                <ConfirmButton action={issueDraftCodesAction} hidden={hidden} className="btn btn-primary" danger={false} confirmLabel={t('Issue codes')}
                  message={t('Issue {n} codes for this draft? They are fixed and never issued again, also when the draft is discarded. The active structure does not change.', { n: codes.toIssue })}>{t('Issue codes')}</ConfirmButton>
              )}
              {mayExport && <a href={`/api/structure-draft/${v.id}/export`} className="btn" data-export-link>{t('Export positions to Excel')}</a>}
            </div>
            {last && <p className="text-xs" data-last-export={lastStamp === ex.stamp ? 'current' : 'stale'}>{lastStamp === ex.stamp
              ? t('Last export {at}: still matches the fixed codes.', { at: fmtDateTime(last.createdAt) })
              : <span className="text-red-700">{t('Last export {at} is out of date: codes changed since. Export again before using it.', { at: fmtDateTime(last.createdAt) })}</span>}</p>}
            {codes.blocks.length > 0 && (
              <Card title={t('What blocks the codes')}>
                <ul className="list-disc space-y-1 pl-5 text-sm text-red-800" data-code-blocks>{codes.blocks.slice(0, 50).map((b) => <li key={b}>{tm(b)}</li>)}</ul>
              </Card>
            )}
            <Card title={t('Structure codes')} pad={false}>
              <table className="tbl" data-unit-codes>
                <thead><tr><th>{t('Unit')}</th><th>{t('Code')}</th><th>{t('Preview')}</th><th>{t('Status')}</th></tr></thead>
                <tbody>{codes.units.map((u) => (
                  <tr key={u.rowId}><td>{u.name}</td><td className="font-mono text-xs">{u.code ?? '—'}</td><td className="font-mono text-xs text-slate-500">{u.state === 'ISSUED' ? '' : u.preview ?? '—'}</td>
                    <td>{u.state === 'ISSUED' ? <Badge tone="green">{t('fixed')}</Badge> : u.state === 'KEEP_LIVE' ? <Badge tone="amber">{t('keeps its active code')}</Badge> : u.state === 'NO_LEVEL' ? <Badge tone="slate">{t('no coding level')}</Badge> : <Badge tone="amber">{t('not issued')}</Badge>}{u.reason && <span className="block text-xs text-red-700">{tm(u.reason)}</span>}</td></tr>
                ))}</tbody>
              </table>
            </Card>
            <Card title={t('PCODE of the positions')} pad={false}>
              <table className="tbl" data-position-codes>
                <thead><tr><th>{t('Position')}</th><th>{t('Active PCODE')}</th><th>{t('Draft code')}</th><th>{t('Preview')}</th><th>KK</th><th>{t('Status')}</th></tr></thead>
                <tbody>{codes.positions.slice(0, 500).map((l) => (
                  <tr key={l.rowId} data-code-state={l.state}><td>{l.title}</td><td className="font-mono text-xs">{l.positionId !== null ? (l.previous ?? (l.current ?? '—')) : '—'}</td>
                    <td className="font-mono text-xs">{l.state === 'VALID' ? l.current : '—'}</td><td className="font-mono text-xs text-slate-500">{l.state === 'VALID' ? '' : l.preview ?? '—'}</td>
                    <td className="text-xs">{l.kk ?? '—'}{l.head ? ` · ${l.head}` : ''}</td>
                    <td><Badge tone={CODE_TONE[l.state]}>{t(CODE_LABEL[l.state])}</Badge>{l.reason && <span className="block text-xs text-slate-600">{tm(l.reason)}</span>}</td></tr>
                ))}</tbody>
              </table>
            </Card>
          </div>
        );
      })()}

      {tab === 'transfers' && await (async () => {
        const sum = await transferSummary(companyId, v.id);
        const mayTemplate = await allowed(moduleRes('core'), 'EXPORT');
        const runId = Number(sp.run) || 0;
        const r = runId ? await db.importRun.findFirst({ where: { id: runId, companyId, type: TRANSFER_IMPORT_TYPE } }) : null;
        const mine = r && JSON.parse(r.result ?? '{}').structureVersionId === v.id ? r : null;
        const plan = mine?.status === 'PREVIEW' && mine.staged ? await planTransferImport(companyId, v.id, { headers: JSON.parse(mine.headers), rows: JSON.parse(mine.staged) }, JSON.parse(mine.mapping)) : null;
        const headers: string[] = mine ? JSON.parse(mine.headers) : [];
        const mapping: Record<string, number> = mine ? JSON.parse(mine.mapping) : {};
        const listOf = (title: string, rows: React.ReactNode[], attr: string, tone: 'blue' | 'amber' | 'red' = 'blue') => (
          <Card title={`${title} (${rows.length})`} className="mt-3">{rows.length ? <ul className={`list-disc space-y-0.5 pl-5 text-sm ${tone === 'red' ? 'text-red-800' : ''}`} data-transfer-list={attr}>{rows.slice(0, 100)}</ul> : <p className="text-sm text-slate-500" data-transfer-list={attr}>—</p>}</Card>
        );
        const section = (action: string, title: string) => {
          const items = plan!.items.filter((i) => i.action === action);
          if (!items.length) return null;
          return (
            <Card key={action} title={`${t(title)} (${items.length})`} pad={false} className="mt-3">
              <table className="tbl" data-transfer-plan={action}>
                <thead><tr><th className="num">{t('Row')}</th><th>{t('Employee')}</th><th>{t('Current position')}</th><th>{t('New position')}</th><th>{t('Day')}</th><th>{t('Reason')}</th>{action === 'update' && <th>{t('Changes')}</th>}</tr></thead>
                <tbody>{items.slice(0, 500).map((i) => (
                  <tr key={i.row}><td className="num">{i.row}</td><td>{i.employee}</td><td className="text-xs">{i.current}<span className="block text-slate-500">{i.currentUnit}</span></td><td className="text-xs">{i.target}<span className="block text-slate-500">{i.targetPath}</span></td><td className="text-xs">{i.date}</td><td className="text-xs">{i.reason}</td>{action === 'update' && <td className="text-xs">{i.changes.map((c) => t(c)).join(', ')}</td>}</tr>
                ))}</tbody>
              </table>
            </Card>
          );
        };
        return (
          <div>
            <Notice tone="blue">{t('Transfers are a plan kept with the draft: no assignment, employee or active position changes now. At the activation (a later step) the current primary assignment ends on the day before the effective date and the new one starts on it; additional assignments are not ended.')}</Notice>
            <div className="flex flex-wrap items-center gap-2" data-transfer-summary={`planned:${sum.planned.length},stale:${sum.stale.length},ending:${sum.ending.length},blocks:${sum.blocks.length}`}>
              <Badge tone="green">{t('with a new position')}: {sum.planned.length - sum.stale.length}</Badge>
              <Badge tone="red">{t('out of date')}: {sum.stale.length}</Badge>
              <Badge tone="slate">{t('stay on a continued position')}: {sum.staying.length}</Badge>
              <Badge tone="red">{t('position ends, no transfer')}: {sum.ending.length}</Badge>
              <Badge tone="amber">{t('no primary assignment')}: {sum.noPrimary.length}</Badge>
            </div>
            {sum.blocks.length > 0 && <Card title={t('What would block an activation')} className="mt-3"><ul className="list-disc space-y-0.5 pl-5 text-sm text-red-800" data-transfer-blocks>{sum.blocks.slice(0, 100).map((b) => <li key={b}>{tm(b)}</li>)}</ul></Card>}
            <Card title={t('Excel: template and import')} className="mt-3">
              <p className="mb-3 text-sm text-slate-600">{t('Download the template, write the New PCODE (from the position export) next to each employee and import the file. The target row is found from the PCODE; employees are found by ID or TabelNo, never by name. Rows without a New PCODE are left out; employees not in the file keep their transfers.')}</p>
              <div className="flex flex-wrap items-end gap-3">
                {mayTemplate && <a href={`/api/structure-draft/${v.id}/transfer-template`} className="btn" data-transfer-template>{t('Download the employee transfer template')}</a>}
                {mayTemplate && <a href={`/api/structure-draft/${v.id}/transfer-template?inactive=1`} className="btn btn-sm">{t('… with inactive employees')}</a>}
                {editable && (
                  <ActionForm action={uploadTransferImportAction} hidden={hidden} className="flex flex-wrap items-end gap-2">
                    <input type="file" name="file" accept=".xlsx" required className="block text-sm" data-transfer-file />
                    <SubmitButton>{t('Import employee transfers')}</SubmitButton>
                  </ActionForm>
                )}
              </div>
            </Card>
            {mine && mine.status !== 'PREVIEW' && <Notice tone="blue"><span data-transfer-run={mine.status}>{t('Import {file}: {status}', { file: mine.fileName, status: t(mine.status.toLowerCase()) })}</span></Notice>}
            {plan && mine && (
              <>
                <Card title={t('Columns of {file}', { file: mine.fileName })} className="mt-3">
                  <ActionForm action={remapTransferImportAction} hidden={{ ...hidden, run: mine.id }} className="grid gap-2 md:grid-cols-3">
                    {TRANSFER_FIELDS.map((f) => (
                      <label key={f.key} className="text-sm"><span className="label">{t(f.label)}</span>
                        <select name={`map_${f.key}`} defaultValue={mapping[f.key] ?? ''} className="input"><option value="">{t('— not in the file —')}</option>{headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}</select>
                      </label>
                    ))}
                    <div className="md:col-span-3"><SubmitButton className="btn">{t('Apply the mapping')}</SubmitButton></div>
                  </ActionForm>
                </Card>
                <div className="mt-3 flex flex-wrap gap-2 text-sm" data-transfer-counts={Object.entries(plan.counts).map(([k, n]) => `${k}:${n}`).join(',')}>
                  <Badge tone="green">{t('new')}: {plan.counts.create}</Badge><Badge tone="amber">{t('updated')}: {plan.counts.update}</Badge><Badge tone="slate">{t('unchanged')}: {plan.counts.unchanged}</Badge>
                  <Badge tone="slate">{t('without a New PCODE')}: {plan.counts.skip}</Badge><Badge tone="red">{t('errors')}: {plan.counts.error}</Badge>
                  <Badge tone="slate">{t('planned transfers not in the file (kept)')}: {plan.untouched}</Badge>
                </div>
                {plan.issues.length > 0 && (
                  <Card title={t('Errors and warnings')} pad={false} className="mt-3">
                    <table className="tbl" data-transfer-issues>
                      <thead><tr><th className="num">{t('Row')}</th><th>{t('Field')}</th><th>{t('Value')}</th><th>{t('Problem')}</th></tr></thead>
                      <tbody>{plan.issues.slice(0, 500).map((i, k) => (
                        <tr key={k} data-issue-level={i.level}><td className="num">{i.row || '—'}</td><td>{t(i.field)}</td><td className="font-mono text-xs">{i.value}</td><td className={i.level === 'error' ? 'text-red-700' : 'text-amber-800'}>{tm(i.reason)}</td></tr>
                      ))}</tbody>
                    </table>
                  </Card>
                )}
                {section('create', 'New transfers')}{section('update', 'Updated transfers')}{section('unchanged', 'Unchanged')}
                {editable && (
                  <div className="mt-3 flex gap-2">
                    {plan.counts.error === 0 && !plan.issues.some((i) => i.level === 'error')
                      ? <ActionForm action={commitTransferImportAction} hidden={{ ...hidden, run: mine.id, revision: draftRevision(v) }}><SubmitButton>{t('Save the transfers in the draft')}</SubmitButton></ActionForm>
                      : <p className="text-sm text-red-700">{t('Correct the errors in the file and read it again; nothing is imported while there are errors.')}</p>}
                    <ActionButton action={cancelTransferImportAction} hidden={{ ...hidden, run: mine.id }}>{t('Cancel')}</ActionButton>
                  </div>
                )}
              </>
            )}
            <Card title={t('Planned transfers')} pad={false} className="mt-3" action={editable ? (
              <EditDialog action={saveTransferAction} hidden={hidden} title={t('Plan a transfer')} label={t('Add')} className="btn btn-sm btn-primary" keepValues>
                <Field label={t('Employee')}><SearchSelect name="employeeId" source="employees" required /></Field>
                <Field label={t('New PCODE')}><input name="pcode" required className="input font-mono" /></Field>
                <Field label={t('Reason for the change')}><input name="reason" className="input" /></Field>
              </EditDialog>) : undefined}>
              {sum.planned.length === 0 ? <Empty>{t('No transfers planned yet.')}</Empty> : (
                <table className="tbl" data-transfers>
                  <thead><tr><th>{t('Employee')}</th><th>{t('New PCODE')}</th><th>{t('Day')}</th><th>{t('Reason')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
                  <tbody>{sum.planned.slice(0, 500).map(({ t: x, stale, employee }) => (
                    <tr key={x.id} data-transfer={x.id} data-transfer-state={stale.length ? 'STALE' : 'VALID'}>
                      <td>{employee.employeeNo} · {employee.fullName}</td><td className="font-mono text-xs">{x.targetPcode}</td><td className="text-xs">{x.effectiveDate.toISOString().slice(0, 10)}</td><td className="text-xs">{x.reason}</td>
                      <td>{stale.length ? <><Badge tone="red">{t('out of date')}</Badge>{stale.map((s2) => <span key={s2} className="block text-xs text-red-700">{tm(s2)}</span>)}</> : <Badge tone="green">{t('valid')}</Badge>}</td>
                      <td className="whitespace-nowrap text-right">{editable && <span className="inline-flex gap-1">
                        <EditDialog action={saveTransferAction} hidden={{ ...hidden, employeeId: x.employeeId }} title={t('Edit the transfer')} label={stale.length ? t('Check again') : t('Edit')} keepValues>
                          <Field label={t('New PCODE')}><input name="pcode" required defaultValue={x.targetPcode} className="input font-mono" /></Field>
                          <Field label={t('Reason for the change')}><input name="reason" defaultValue={x.reason} className="input" /></Field>
                        </EditDialog>
                        <ConfirmButton action={cancelTransferAction} hidden={{ ...hidden, transfer: x.id }} confirmLabel={t('Cancel the transfer')} message={t('Cancel the transfer of {name}? It stays in the history.', { name: employee.fullName })}>{t('Cancel')}</ConfirmButton>
                      </span>}</td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
            </Card>
            {listOf(t('Position not continued, no transfer — blocks an activation'), sum.ending.map(({ e, a }) => <li key={e.id}>{e.employeeNo} · {e.fullName} — {a.position.pcode} {a.position.title}</li>), 'ending', 'red')}
            {listOf(t('Additional assignments on positions not continued — end them first'), sum.additionalEnding.map((a) => <li key={a.id}>{a.position.pcode} {a.position.title} (#{a.id})</li>), 'additional', 'red')}
            {listOf(t('Stay on a continued position (no transfer needed)'), sum.staying.map(({ e, a }) => <li key={e.id}>{e.employeeNo} · {e.fullName} — {a.position.pcode}</li>), 'staying')}
            {listOf(t('Without a primary assignment and without a transfer'), sum.noPrimary.map((e) => <li key={e.id}>{e.employeeNo} · {e.fullName}</li>), 'noprimary')}
            {listOf(t('New empty positions (headcount, nobody planned)'), sum.vacant.map((p) => <li key={p.id}>{p.pcode ?? t('given later')} · {p.title} — {t('headcount {n}', { n: p.headcount })}{p.positionId === null ? ` · ${t('new')}` : ''}</li>), 'vacant')}
            {listOf(t('More employees planned than the headcount (a warning, no limit)'), sum.over.map((p) => <li key={p.id}>{p.pcode} · {p.title} — {t('{a} planned, headcount {b}', { a: p.planned, b: p.headcount })}</li>), 'over', 'amber')}
          </div>
        );
      })()}

      {tab === 'changes' && (
        <div className="space-y-4">
          <Card title={t('Changed in the active structure since the draft was made')} pad={false}>
            {overview.stale.length === 0 ? <Empty>{editable ? t('Nothing changed.') : t('Not checked for a draft that is no longer open.')}</Empty> : (
              <table className="tbl" data-stale-list>
                <thead><tr><th>{t('Record')}</th><th>{t('Change')}</th><th>{t('Active structure / draft')}</th><th className="text-right">{t('Decision')}</th></tr></thead>
                <tbody>
                  {overview.stale.map((s) => (
                    <tr key={`${s.kind}-${s.id}`} data-stale-item={`${s.kind}-${s.id}`}>
                      <td>{s.kind === 'unit' ? t('Unit') : t('Position')}: <span className="font-medium">{s.label}</span>{s.rowId === null && <span className="block text-xs text-slate-500">{t('not in the draft')}</span>}</td>
                      <td>{s.change === 'CHANGED' ? t('changed') : s.change === 'ADDED' ? t('added') : t('deleted')}</td>
                      <td className="text-xs">{s.fields.length ? s.fields.map((f) => <div key={f.field}>{t(f.field)}: <span className="text-slate-900">{f.live}</span> / <span className="text-slate-500">{f.draft}</span></div>) : '—'}</td>
                      <td className="whitespace-nowrap text-right">{editable && <span className="inline-flex flex-wrap justify-end gap-1">
                        {(s.change === 'CHANGED' && s.rowId !== null ? ['TAKE_LIVE', 'KEEP_DRAFT'] : s.change === 'ADDED' ? ['ADD', 'IGNORE'] : s.change === 'GONE' && s.rowId !== null ? ['REMOVE_ROW', 'KEEP_AS_NEW'] : ['IGNORE']).map((d) => (
                          <ActionButton key={d} action={resolveStaleAction} hidden={{ ...hidden, kind: s.kind, id: s.id, decision: d }}>{t(DECISION_LABEL[d])}</ActionButton>
                        ))}
                      </span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title={t('Not continued in the draft')} pad={false}>
            <p className="px-4 pt-3 text-xs text-slate-500">{t('Existing units and positions without a row in the draft would not be part of the new version. Nothing is decided by a name.')}</p>
            {overview.notContinuedUnits.length + overview.notContinuedPositions.length === 0 ? <Empty>{t('Every existing unit and position is continued.')}</Empty> : (
              <table className="tbl" data-not-continued>
                <thead><tr><th>{t('Record')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
                <tbody>
                  {[...overview.notContinuedUnits.map((u) => ({ kind: 'unit' as const, id: u.id, label: `${u.code ?? ''} ${u.name}`.trim(), confirmed: u.confirmed })),
                    ...overview.notContinuedPositions.map((p) => ({ kind: 'position' as const, id: p.id, label: `${p.pcode} ${p.title}`, confirmed: p.confirmed }))].slice(0, 300).map((r) => (
                    <tr key={`${r.kind}-${r.id}`} data-not-continued-item={`${r.kind}-${r.id}`}>
                      <td>{r.kind === 'unit' ? t('Unit') : t('Position')}: {r.label}</td>
                      <td>{r.confirmed ? <Badge tone="red">{t('taken out by the administrator')}</Badge> : <Badge tone="slate">{t('not in the draft')}</Badge>}</td>
                      <td className="text-right">{editable && <ActionButton action={restoreLiveAction} hidden={{ ...hidden, kind: r.kind, id: r.id }}>{t('Add to the draft')}</ActionButton>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Notice tone="blue">{t('Merging and splitting units or positions are not supported yet: one existing record is continued by one draft record at most, and no one-to-one pairing is made up.')}</Notice>
        </div>
      )}

      {tab === 'import' && await (async () => {
        const runId = Number(sp.run) || 0;
        const r = runId ? await db.importRun.findFirst({ where: { id: runId, companyId, type: DRAFT_IMPORT_TYPE } }) : null;
        const mine = r && JSON.parse(r.result ?? '{}').structureVersionId === v.id ? r : null;
        const plan = mine?.status === 'PREVIEW' && mine.staged ? await planDraftImport(companyId, v.id, { headers: JSON.parse(mine.headers), rows: JSON.parse(mine.staged) } as Sheet, JSON.parse(mine.mapping)) : null;
        const headers: string[] = mine ? JSON.parse(mine.headers) : [];
        const mapping: Record<string, number> = mine ? JSON.parse(mine.mapping) : {};
        const recent = await db.importRun.findMany({ where: { companyId, type: DRAFT_IMPORT_TYPE }, orderBy: { id: 'desc' }, take: 20 });
        const runs = recent.filter((x) => JSON.parse(x.result ?? '{}').structureVersionId === v.id).slice(0, 5);
        const section = (action: string, title: string) => {
          const list = plan!.items.filter((i) => i.action === action);
          if (!list.length) return null;
          return (
            <Card key={action} title={`${t(title)} (${list.length})`} pad={false} className="mt-3">
              <table className="tbl" data-plan={action}>
                <thead><tr><th className="num">{t('Row')}</th><th>{t('Record type')}</th><th>{t('External key')}</th><th>{t('Name')}</th><th>{t('Continues')}</th>{action === 'update' && <th>{t('Changes')}</th>}</tr></thead>
                <tbody>{list.slice(0, 500).map((i) => (
                  <tr key={i.row}><td className="num">{i.row}</td><td>{i.kind === 'unit' ? t('Unit') : t('Position')}</td><td className="font-mono text-xs">{i.key}</td><td>{i.name}</td><td className="text-xs">{i.continues ?? '—'}</td>{action === 'update' && <td className="text-xs">{i.changes.map((c) => t(c)).join(', ')}</td>}</tr>
                ))}</tbody>
              </table>
            </Card>
          );
        };
        return (
          <div>
            <Notice tone="blue"><span data-draft-import-scope>{t('This import changes only the draft. The current structure stays in force until a new version is activated.')}</span></Notice>
            <Card title={t('Import units and positions into the draft')}>
              <p className="mb-3 text-sm text-slate-600">{t('One sheet holds units and positions. Every row has an external key; parents and "reports to" refer to keys, in any order. A row continues an existing record only by its Existing ID — never by its name. Importing the same file again changes the same draft rows. Rows of the draft that are not in the file stay as they are.')}</p>
              <div className="flex flex-wrap items-end gap-3">
                <a href="/api/structure-draft/template" className="btn">{t('Download the template')}</a>
                {editable && (
                  <ActionForm action={uploadDraftImportAction} hidden={hidden} className="flex flex-wrap items-end gap-2">
                    <input type="file" name="file" accept=".xlsx" required className="block text-sm" />
                    <SubmitButton>{t('Read the file')}</SubmitButton>
                  </ActionForm>
                )}
              </div>
            </Card>
            {mine && mine.status !== 'PREVIEW' && <Notice tone="blue"><span data-run-status={mine.status}>{t('Import {file}: {status}', { file: mine.fileName, status: t(mine.status.toLowerCase()) })}</span></Notice>}
            {plan && mine && (
              <>
                <Card title={t('Columns of {file}', { file: mine.fileName })} className="mt-3">
                  <ActionForm action={remapDraftImportAction} hidden={{ ...hidden, run: mine.id }} className="grid gap-2 md:grid-cols-3">
                    {DRAFT_FIELDS.map((f) => (
                      <label key={f.key} className="text-sm"><span className="label">{t(f.label)}{f.required ? ' *' : ''}</span>
                        <select name={`map_${f.key}`} defaultValue={mapping[f.key] ?? ''} className="input"><option value="">{t('— not in the file —')}</option>{headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}</select>
                      </label>
                    ))}
                    <div className="md:col-span-3"><SubmitButton className="btn">{t('Apply the mapping')}</SubmitButton></div>
                  </ActionForm>
                </Card>
                <div className="mt-3 flex flex-wrap gap-2 text-sm" data-plan-counts={Object.entries(plan.counts).map(([k, n]) => `${k}:${n}`).join(',')}>
                  <Badge tone="green">{t('new')}: {plan.counts.create}</Badge><Badge tone="amber">{t('updated')}: {plan.counts.update}</Badge>
                  <Badge tone="red">{t('taken out')}: {plan.counts.remove}</Badge><Badge tone="slate">{t('unchanged')}: {plan.counts.unchanged}</Badge><Badge tone="red">{t('errors')}: {plan.counts.error}</Badge>
                </div>
                {plan.issues.length > 0 && (
                  <Card title={t('Errors and warnings')} pad={false} className="mt-3">
                    <table className="tbl" data-plan-issues>
                      <thead><tr><th className="num">{t('Row')}</th><th>{t('Field')}</th><th>{t('Value')}</th><th>{t('Problem')}</th></tr></thead>
                      <tbody>{plan.issues.slice(0, 500).map((i, k) => (
                        <tr key={k} data-issue-level={i.level}><td className="num">{i.row || '—'}</td><td>{t(i.field)}</td><td className="font-mono text-xs">{i.value}</td><td className={i.level === 'error' ? 'text-red-700' : 'text-amber-800'}>{tm(i.reason)}</td></tr>
                      ))}</tbody>
                    </table>
                  </Card>
                )}
                {section('create', 'New in the draft')}{section('update', 'Updated draft records')}{section('remove', 'Taken out of the draft')}{section('unchanged', 'Unchanged')}
                <Card title={`${t('Draft records not in the file — left as they are')} (${plan.untouched.length})`} className="mt-3">
                  <p className="text-xs text-slate-600" data-untouched={plan.untouched.length}>{plan.untouched.slice(0, 40).map((u) => u.name).join(' · ')}{plan.untouched.length > 40 ? ' …' : ''}</p>
                </Card>
                {editable && (
                  <div className="mt-3 flex gap-2">
                    {plan.counts.error === 0 && !plan.issues.some((i) => i.level === 'error')
                      ? <ActionForm action={commitDraftImportAction} hidden={{ ...hidden, run: mine.id, revision: draftRevision(v) }}><SubmitButton>{t('Import into the draft')}</SubmitButton></ActionForm>
                      : <p className="text-sm text-red-700">{t('Correct the errors in the file and read it again; nothing is imported while there are errors.')}</p>}
                    <ActionButton action={cancelDraftImportAction} hidden={{ ...hidden, run: mine.id }}>{t('Cancel')}</ActionButton>
                  </div>
                )}
              </>
            )}
            {runs.length > 0 && (
              <Card title={t('Imports into this draft')} pad={false} className="mt-3">
                <table className="tbl"><tbody>{runs.map((x) => (
                  <tr key={x.id}><td><Link className="text-brand-700 hover:underline" href={`${base}?tab=import&run=${x.id}`}>{x.fileName}</Link></td><td>{t(x.status.toLowerCase())}</td><td className="text-xs">{fmtDateTime(x.createdAt)} · {x.userName}</td><td className="text-xs">{x.status === 'COMPLETED' ? t('{a} new, {b} updated, {c} unchanged', { a: x.rowsCreated, b: x.rowsUpdated, c: x.rowsSkipped }) : ''}</td></tr>
                ))}</tbody></table>
              </Card>
            )}
          </div>
        );
      })()}

      {tab === 'blocks' && (
        <Card title={t('What an activation would have to resolve')}>
          <p className="mb-3 text-sm text-slate-600">{t('Activation is a later step and not available yet. This list shows what is open today.')}</p>
          <ul className="list-disc space-y-1 pl-5 text-sm" data-blocks>
            <li data-block="depth">{t('The structure has at most {n} levels; a deeper draft is refused when it is saved.', { n: MAX_LEVEL })}</li>
            <li data-block="uncoded">{t('Positions kept in the new version whose path is not fully coded: {n}', { n: overview.blocks.uncodedPath })}</li>
            <li data-block="levelcode">{t('Units with a coding level but no code yet (given in a later step): {n}', { n: overview.blocks.levelWithoutCode })}</li>
            <li data-block="codes">{t('Positions without an issued code (given in a later step): {n}', { n: overview.blocks.newPositionsWithoutCode })}</li>
            <li data-block="stale">{t('Open changes of the active structure: {n}', { n: overview.blocks.stale })}</li>
            <li data-block="deps">{t('Units not continued still have: {a} current assignments, {b} curation assignments, {c} access grants; positions not continued have {d} current assignments.', { a: overview.dependencies.assignOnUnits, b: overview.dependencies.curationOnUnits, c: overview.dependencies.accessOnUnits, d: overview.dependencies.assignOnPositions })}</li>
          </ul>
          <p className="mt-3 text-xs text-slate-500">{t('Units that are not continued need no code; their dependencies are checked separately.')}</p>
        </Card>
      )}
      {!editable && <p className="mt-3 text-xs text-slate-500">{t('This version is read only.')} {unitLabel.size} {t('units')}</p>}
    </>
  );
}

const DECISION_LABEL: Record<string, string> = {
  TAKE_LIVE: 'Take the active values', KEEP_DRAFT: 'Keep the draft', ADD: 'Add to the draft', IGNORE: 'Leave out', REMOVE_ROW: 'Take out of the draft', KEEP_AS_NEW: 'Keep as a new record',
};
