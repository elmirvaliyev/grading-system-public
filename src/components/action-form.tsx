'use client';

import { createContext, startTransition, useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import type { ActionResult } from '@/app/actions/helpers';
import { useI18n } from '@/i18n/client';

type Action = (prev: ActionResult, fd: FormData) => Promise<ActionResult>;

export function SubmitButton({ children, className = 'btn btn-primary' }: { children: React.ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  const { t } = useI18n();
  return <button type="submit" className={className} disabled={pending}>{pending ? t('Working…') : children}</button>;
}

export function Message({ state }: { state: ActionResult }) {
  const { tm } = useI18n();
  if (state.error && state.ack) return <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-grading-impact>{tm(state.error)}</p>;
  if (state.error) return <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{tm(state.error)}</p>;
  if (state.ok) return <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{tm(state.ok)}</p>;
  return null;
}

/**
 * The separate approval of a change's effect on the results of the active grading period. Shown only when the
 * server refused the change with that effect as its message (state.ack, src/server/recalc-guard.ts).
 */
export function GradingAck() {
  const { t } = useI18n();
  return (
    <label className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <input type="checkbox" name="gradingAck" required className="mt-1" data-grading-ack />
      <span>{t('I have seen the effect on the results and approve the recalculation of the active period.')}</span>
    </label>
  );
}

/** A form bound to a server action that shows the action's success or error message. */
export function ActionForm({ action, children, className, hidden, inlineMessage = false, onSuccess, keepValues = false }: {
  action: Action; children: React.ReactNode; className?: string; hidden?: Record<string, string | number>; inlineMessage?: boolean; onSuccess?: () => void;
  /** keep what was typed when the server refuses the save (React resets a form after its action otherwise) */
  keepValues?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const last = useRef(state);
  useEffect(() => {
    if (state !== last.current && state.ok) onSuccess?.();
    last.current = state;
  }, [state, onSuccess]);
  if (keepValues) {
    const submit = (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      startTransition(() => formAction(fd));
    };
    return (
      // action stays for submits without JavaScript; in the browser onSubmit sends it without the reset
      <form action={formAction} onSubmit={submit} className={className} aria-busy={pending}>
        {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <fieldset disabled={pending} className="m-0 min-w-0 border-0 p-0">{children}</fieldset>
        {(state.error || state.ok) && <div className={inlineMessage ? 'basis-full' : 'mt-3'}><Message state={state} />{state.ack && <GradingAck />}</div>}
      </form>
    );
  }
  return (
    <form action={formAction} className={className}>
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {(state.error || state.ok) && <div className={inlineMessage ? 'basis-full' : 'mt-3'}><Message state={state} />{state.ack && <GradingAck />}</div>}
    </form>
  );
}

/**
 * Whether the dialog around a form has been opened yet. A form in a closed dialog is still rendered (its fields
 * and current values), but a long option list needs to be there only once it opens: rendered for every row of a
 * table it made the page grow with rows × options (scripts/perf-check.ts). Outside a dialog: always true.
 */
export const DialogOpened = createContext(true);

/** A native <dialog> with a title, used for edit forms and confirmations. */
export function Modal({ open, onClose, title, children, wide = false }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    // opened from table cells: must not inherit their alignment, nowrap or uppercase
    <dialog ref={ref} onClose={onClose} onCancel={onClose} className={`whitespace-normal rounded-lg p-0 text-left normal-case tracking-normal shadow-xl backdrop:bg-slate-900/40 ${wide ? 'w-[min(56rem,95vw)]' : 'w-[min(32rem,95vw)]'}`}>
      {/* always rendered (a closed <dialog> is hidden), so the forms also work without JavaScript */}
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="Close">✕</button>
      </div>
      <div className="max-h-[75vh] overflow-y-auto px-5 py-4"><DialogOpened.Provider value={opened}>{children}</DialogOpened.Provider></div>
    </dialog>
  );
}

/**
 * A button that opens an edit form in a modal. The form has Save and Cancel; the modal closes
 * after a successful save.
 */
export function EditDialog({ action, hidden, title, label, children, className = 'btn btn-sm', wide, submitLabel, keepValues }: {
  action: Action; hidden?: Record<string, string | number>; title: string; label: string; children: React.ReactNode; className?: string; wide?: boolean; submitLabel?: string; keepValues?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{label}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={title} wide={wide}>
        <ActionForm action={action} hidden={hidden} onSuccess={() => setOpen(false)} keepValues={keepValues}>
          <div className="space-y-3">{children}</div>
          <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{t('Cancel')}</button>
            <SubmitButton>{submitLabel ?? t('Save')}</SubmitButton>
          </div>
        </ActionForm>
      </Modal>
    </>
  );
}

/** A button that asks for confirmation in a dialog before running a server action. */
export function ConfirmButton({ action, hidden, children, className = 'btn btn-sm', message, confirmLabel, danger = true, onDone }: {
  action: Action; hidden: Record<string, string | number>; children: React.ReactNode; className?: string; message: string; confirmLabel?: string; danger?: boolean;
  /** called after a successful run (e.g. a list in a dialog reloads) */
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState(action, {});
  const { t, tm } = useI18n();
  const last = useRef(state);
  useEffect(() => {
    if (state !== last.current && state.ok) { setOpen(false); onDone?.(); }
    last.current = state;
  }, [state, onDone]);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{children}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('Please confirm')}>
        <form action={formAction}>
          {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <p className="text-sm text-slate-700">{message}</p>
          {state.error && <div className="mt-3"><Message state={state} />{state.ack && <GradingAck />}</div>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{t('Cancel')}</button>
            <SubmitButton className={danger ? 'btn border-red-600 bg-red-600 text-white hover:bg-red-700' : 'btn btn-primary'}>{confirmLabel ?? t('Confirm')}</SubmitButton>
          </div>
        </form>
      </Modal>
      {!open && state.ok && <span className="sr-only" role="status">{tm(state.ok)}</span>}
    </>
  );
}

/** Kept for simple one-click actions that are not destructive. */
export function ActionButton({ action, hidden, children, className = 'btn btn-sm', onDone }: {
  action: Action; hidden: Record<string, string | number>; children: React.ReactNode; className?: string; onDone?: () => void;
}) {
  const [state, formAction] = useActionState(action, {});
  const { tm } = useI18n();
  const last = useRef(state);
  useEffect(() => {
    if (state !== last.current && state.ok) onDone?.();
    last.current = state;
  }, [state, onDone]);
  return (
    <form action={formAction} className="inline-block">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <SubmitButton className={className}>{children}</SubmitButton>
      {state.error && !state.ack && <p role="alert" className="mt-1 max-w-xs text-xs text-red-700">{tm(state.error)}</p>}
      {state.ack && <div className="mt-2 max-w-sm whitespace-normal text-left"><Message state={state} /><GradingAck /></div>}
    </form>
  );
}

/** Small labelled field for modal forms. */
export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}
