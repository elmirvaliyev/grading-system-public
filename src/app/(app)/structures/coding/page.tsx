import Link from 'next/link';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { evaluateDraft, ISSUE_TEXT } from '@/core/coding-draft';
import { pcodeStatus } from '@/core/position-codes';
import { ActionButton, ActionForm, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { ConfirmButton } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import {
  acceptProposalAction, applyBranchAction, discardDraftAction, enableAutoPcodeAction, prepareSchemeAction, rebaseDraftAction, renameSegmentAction,
  setDecisionAction, startDraftAction,
} from '@/app/actions/coding';

export const dynamic = 'force-dynamic';

/**
 * Structure coding (roadmap B4.4): the company's coding scheme and the administrator's DRAFT map.
 * Administrators only. A draft never changes the active structure, the positions or grading. A ready
 * branch of it is approved and applied on its own (applyBranchAction): only that writes levels and codes.
 */
export default async function StructureCodingPage() {
  const user = await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const ev = await evaluateDraft(user.companyId ?? 1);
  const pc = await pcodeStatus(user.companyId ?? 1);
  const segName = (s: { nameAz: string; nameEn: string }) => (locale === 'az' ? s.nameAz : s.nameEn);
  const tone = { high: 'green', medium: 'amber', low: 'red', none: 'slate' } as const;
  const draft = ev.draft;

  return (
    <>
      <PageHeader title={t('Structure coding')} subtitle={t('Coding scheme and a draft map of the organisational structure. A draft changes nothing in the active structure, the positions or grading.')}>
        <Link href="/structures" className="btn">← {t('Organisational Structure')}</Link>
      </PageHeader>

      <Notice tone="blue">{t('Prepare the scheme and a decision per unit, then approve and apply the branches that are ready, one by one. Branches that are not ready stay as they are. Automatic PCODE is issued only on coded structure paths.')}</Notice>

      {ev.ambiguous.length > 0 && (
        <Card title={t('Structures that need a decision')} className="mt-4" pad={false}>
          <ul className="divide-y divide-slate-100 text-sm" data-ambiguous>
            {ev.ambiguous.map((a, i) => (
              <li key={i} className="px-4 py-2">
                {a.units.map((u) => <span key={u.id} className="mr-3"><b>{u.name}</b> <span className="font-mono text-xs text-slate-500">{u.code} · {u.type} · {t('level {n}', { n: u.level })} · {t('positions {home}/{chain}', { home: u.homePositions, chain: u.chainPositions })}</span></span>)}
                <div className="mt-1 text-xs text-slate-600">
                  {a.kind === 'SAME_NAME_PAIR'
                    ? t('Fact: the same name twice, once with grading type Rəhbərlik and once as its sub-unit Şöbə. Fact: the original workbook wrote the division in column Structure 1 (type Rəhbərlik) and again in Structure 2 (type Şöbə), and the import created a unit per column. Possible meaning (not confirmed): one division that reports directly to the top management. Decide which record is coded on which level.')
                    : t('Fact: grading type Rəhbərlik without a division name and without sub-units. Possible meaning (not confirmed): the top management office. Decide whether it is coded, and on which level.')}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={t('Coding scheme')} className="mt-4" pad={false} action={!ev.scheme && <ActionButton action={prepareSchemeAction} hidden={{}} className="btn btn-sm btn-primary">{t('Prepare the approved scheme')}</ActionButton>}>
        {!ev.scheme ? <p className="px-4 py-3 text-sm text-slate-600">{t('No scheme yet. The approved scheme has five levels: Curation, Department, Division, Section, Site (KK DD SS BB AA) and a three-digit position number. A missing level is 00.')}</p> : (
          <table className="tbl" data-scheme>
            <thead><tr><th>{t('Order')}</th><th>{t('Code')}</th><th>{t('Name (AZ)')}</th><th>{t('Name (EN)')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {ev.scheme.segments.map((s) => (
                <tr key={s.id}>
                  <td className="num">{s.position}</td><td className="font-mono">{s.code}</td><td>{s.nameAz}</td><td>{s.nameEn}</td>
                  <td className="text-right">
                    <EditDialog action={renameSegmentAction} hidden={{ id: s.id }} title={t('Edit coding level')} label={t('Edit')} keepValues>
                      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={s.nameAz} required className="input" /></Field>
                      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={s.nameEn} required className="input" /></Field>
                    </EditDialog>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={t('Automatic PCODE')} className="mt-4" action={ev.scheme && !pc.enabled && (pc.mapped > 0
        ? <ActionButton action={enableAutoPcodeAction} hidden={{}} className="btn btn-sm btn-primary">{t('Switch on automatic PCODE')}</ActionButton>
        : <button type="button" className="btn btn-sm" disabled title={t('No unit has a coding level yet')} data-pcode-enable-closed>{t('Switch on automatic PCODE')}</button>)}>
        <div className="space-y-2 text-sm" data-pcode-status={pc.enabled ? 'on' : 'off'}>
          <p>{t('Format')}: <span className="font-mono">KK | DD | SS | BB | AA | VVV</span> — {t('e.g.')} <span className="font-mono">01 | 02 | 02 | 00 | 00 | 002</span>. {t('A level the path does not have is 00; a unit without a coding level is not 00 — it stops the code.')}</p>
          <p>{t('State')}: {pc.enabled ? <Badge tone="green">{t('switched on')}</Badge> : <Badge tone="amber">{t('not switched on')}</Badge>} · {t('units with a coding level: {mapped} of {total}', { mapped: pc.mapped, total: pc.total })}</p>
          {pc.missing.length > 0 && <div><b>{t('What is missing')}:</b><ul className="ml-5 list-disc">{pc.missing.map((m) => <li key={m}>{t(m)}</li>)}</ul></div>}
          <p className="text-xs text-slate-500">{t('The code is issued by the server when a position is saved: the next number of its full prefix, under a lock, never reused — also after deactivation or deletion. The existing codes stay as they are; a later step converts them with history.')}</p>
        </div>
      </Card>

      {ev.scheme && (
        <Card title={t('Draft map')} className="mt-4" action={draft
          ? <span className="flex gap-1">
              {ev.stale && <ActionButton action={rebaseDraftAction} hidden={{ draftId: draft.id }}>{t('Base on the current structure')}</ActionButton>}
              <ConfirmButton action={discardDraftAction} hidden={{ draftId: draft.id }} message={t('Discard this draft? Its decisions are kept in the audit log only.')} confirmLabel={t('Discard')}>{t('Discard')}</ConfirmButton>
            </span>
          : <ActionButton action={startDraftAction} hidden={{}} className="btn btn-sm btn-primary">{t('Start a draft')}</ActionButton>}>
          {!draft ? <p className="text-sm text-slate-600">{t('No open draft. A draft keeps your decisions apart from the active structure until a later step can apply them.')}</p> : (
            <div className="space-y-2 text-sm" data-draft={draft.id}>
              <p>{t('Draft {id} · started by {who} · last change {when}', { id: draft.id, who: draft.createdBy, when: draft.updatedAt.toISOString().slice(0, 16).replace('T', ' ') })}</p>
              {ev.stale && <Notice tone="red"><span data-stale>{t('The structure, the scheme or the curations changed after this draft was made. Review the decisions, then base the draft on the current structure.')}</span></Notice>}
              {ev.blockers.length > 0 && (
                <div data-blockers>
                  <b>{t('Open points of the draft')}:</b>
                  <ul className="ml-5 list-disc">{ev.blockers.map((b) => <li key={b.code}>{t(ISSUE_TEXT[b.code])}: {b.count}</li>)}</ul>
                </div>
              )}
              <div data-closed>
                <b>{t('Still closed in this step')}:</b>
                <ul className="ml-5 list-disc text-slate-600">{ev.closed.map((r) => <li key={r}>{t(r)}</li>)}</ul>
              </div>
            </div>
          )}
        </Card>
      )}

      {draft && ev.scheme && (
        <Card title={t('Branches')} className="mt-4" pad={false}>
          <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('A branch starts at a unit that is not coded yet, directly below a coded unit or on top, and takes the units below it that have a coding level in the draft. Applying gives them their codes in one step; units without a decision stay as they are, with everything below them.')}</p>
          <table className="tbl" data-branches>
            <thead><tr><th>{t('Branch')}</th><th>{t('State')}</th><th>{t('Units and codes')}</th><th>{t('Stays as it is')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {[...ev.branches].sort((a, b) => Number(b.ready) - Number(a.ready) || a.root.id - b.root.id).map((b) => (
                <tr key={b.root.id} data-branch={b.root.id} data-branch-state={b.ready ? 'ready' : 'blocked'}>
                  <td><span className="font-mono text-xs text-slate-500">{b.root.code}</span> {b.root.name}</td>
                  <td>{b.ready ? <Badge tone="green">{t('ready')}</Badge> : <Badge tone="amber">{t('blocked')}</Badge>}
                    {!b.ready && <ul className="mt-1 list-disc pl-4 text-xs text-amber-900">{b.blockers.map((x, i) => <li key={i}>{x.unit && <b>{x.unit}: </b>}{t(x.reason)}</li>)}</ul>}
                  </td>
                  <td className="text-xs">{b.unitIds.length === 0 ? '—' : b.unitIds.map((id) => { const r = ev.rows.find((x) => x.unit.id === id)!; return <div key={id}><span className="font-mono">{r.previewPrefix ?? '—'}</span> {r.unit.code} {r.unit.name}</div>; })}
                    {b.unitIds.length > 0 && <div className="text-slate-400">{t('preview — not reserved')}</div>}
                  </td>
                  <td className="num text-xs">{b.leftOut.length}</td>
                  <td className="text-right">{b.ready && (
                    <ConfirmButton action={applyBranchAction} hidden={{ draftId: draft.id, unitId: b.root.id, version: draft.updatedAt.toISOString() }} className="btn btn-sm btn-primary" danger={false} confirmLabel={t('Apply this branch')}
                      message={t('Approve and apply this branch? {n} unit(s) get their coding level and code in the active structure. A coded unit is not moved or recoded afterwards in this version.', { n: b.unitIds.length })}>{t('Apply this branch')}</ConfirmButton>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Notice tone="blue"><span data-curation-link>{t('KK is the code of a curation head (a person). Heads and the units given to them are managed on the Curation page.')} <Link href="/structures/curation" className="underline">{t('Curation')}</Link></span></Notice>

      {draft && ev.scheme && (
        <Card title={t('Units')} className="mt-4" pad={false}>
          <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('A suggestion is never applied by itself: take it over or choose a level per unit. Codes shown are a preview (by unit id, not reserved).')}</p>
          <table className="tbl" data-draft-units>
            <thead><tr><th>{t('Unit')}</th><th>{t('Grading type')}</th><th className="num">{t('Positions')}</th><th>{t('Suggestion')}</th><th>{t('Decision')}</th><th>{t('Code preview')}</th><th>{t('Issues')}</th></tr></thead>
            <tbody>
              {ev.rows.map((r) => (
                <tr key={r.unit.id} data-unit={r.unit.id}>
                  <td style={{ paddingLeft: `${0.75 + (r.unit.depth - 1) * 1.25}rem` }}><span className="font-mono text-xs text-slate-500">{r.unit.code}</span> {r.unit.name}</td>
                  <td className="text-xs">{r.unit.type}</td>
                  <td className="num text-xs">{r.unit.homePositions}/{r.unit.chainPositions}</td>
                  <td className="text-xs" title={r.proposal.basis}>
                    {r.proposal.level ? <><b>{r.proposal.level}</b> <Badge tone={tone[r.proposal.confidence]}>{t(r.proposal.confidence)}</Badge></> : <span className="text-slate-400">—</span>}
                    {r.proposal.level && r.decision.kind === 'UNDECIDED' && <div className="mt-1"><ActionButton action={acceptProposalAction} hidden={{ unitId: r.unit.id }}>{t('Take over')}</ActionButton></div>}
                  </td>
                  <td>
                    {r.decision.kind === 'APPLIED' ? <span data-applied><Badge tone="green">{t('coded')}</Badge> <span className="font-mono text-xs">{r.decision.segment?.code} {r.previewCode}</span></span> : (
                    <ActionForm action={setDecisionAction} hidden={{ draftId: draft.id, unitId: r.unit.id }} inlineMessage className="flex flex-wrap items-center gap-1">
                      <select name="decision" defaultValue={r.decision.kind === 'LEVEL' ? String(r.decision.segment!.id) : r.decision.kind === 'EXCLUDED' ? 'EXCLUDED' : ''} className="input py-1 text-xs">
                        <option value="">{t('— no decision —')}</option>
                        {ev.scheme!.segments.filter((s) => s.position !== 1).map((s) => <option key={s.id} value={s.id}>{s.code} {segName(s)}</option>)}
                        <option value="EXCLUDED">{t('Not coded')}</option>
                      </select>
                      <SubmitButton className="btn btn-sm">{t('Save')}</SubmitButton>
                    </ActionForm>)}
                  </td>
                  <td className="whitespace-nowrap font-mono text-xs">{r.previewPrefix ?? '—'}{r.previewCode && <span className="block text-slate-400">{r.decision.kind === 'APPLIED' ? t('in the active structure') : t('preview')} {r.previewCode}</span>}</td>
                  <td className="text-xs">{r.issues.map((i) => <div key={i} className={i === 'UNDECIDED' ? 'text-slate-500' : 'text-red-700'}>{t(ISSUE_TEXT[i])}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
