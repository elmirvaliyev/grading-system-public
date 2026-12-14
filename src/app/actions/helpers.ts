import { ForbiddenError } from '@/server/auth';
import { RuleError } from '@/server/model-repo';
import { ExpressionError } from '@/engine/expression';
import { CoreError } from '@/core/lookups';
import { GradingAckError } from '@/server/recalc-guard';

/** `ack`: the refusal waits for a separate approval of its effect on grading results (src/server/recalc-guard.ts). */
export interface ActionResult<T = unknown> { ok?: string; error?: string; data?: T; ack?: boolean }

export class InputError extends Error {}

/** Runs a server action body and turns expected failures into a message for the form. */
export async function run<T>(fn: () => Promise<{ ok?: string; data?: T } | string | void>): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    if (typeof r === 'string') return { ok: r };
    return { ok: r?.ok ?? 'Saved', data: r?.data };
  } catch (e) {
    if (e instanceof GradingAckError) return { error: e.message, ack: true };
    if (e instanceof ForbiddenError || e instanceof CoreError || e instanceof RuleError || e instanceof InputError || e instanceof ExpressionError) return { error: e.message };
    const code = (e as { code?: string }).code;
    if (code === 'P2002') return { error: 'A record with this code already exists.' };
    if (code === 'P2003') return { error: 'Other records refer to this record, so this change is not possible.' };
    // a rule of the database itself (check constraint or integrity trigger): show its message
    const dbRule = /(?:ERROR|Error occurred during query execution:[^]*?message): "?([^"\n]+?(?:circular|another company|one company|append-only|coding level|first coding level|position code|competency|violates check constraint)[^"\n]*)/i.exec((e as Error).message ?? '');
    if (dbRule) return { error: dbRule[1].replace(/^ERROR:\s*/, '') };
    // Next.js redirects are thrown; let them through
    if ((e as { digest?: string }).digest?.startsWith('NEXT_')) throw e;
    console.error(e);
    return { error: (e as Error).message || 'Unexpected error' };
  }
}

export const text = (fd: FormData, key: string): string => String(fd.get(key) ?? '').trim();
export const raw = (fd: FormData, key: string): string => String(fd.get(key) ?? '');
export const flag = (fd: FormData, key: string): boolean => ['on', 'true', '1'].includes(String(fd.get(key) ?? ''));

/** Parses "0.35", "0,35" or "35%". */
export function parseNumber(input: string, label: string): number {
  const s = input.trim().replace(/\s/g, '').replace(',', '.');
  const pct = s.endsWith('%');
  const n = Number(pct ? s.slice(0, -1) : s);
  if (s === '' || !Number.isFinite(n)) throw new InputError(`${label}: "${input}" is not a number.`);
  return pct ? n / 100 : n;
}
export function number(fd: FormData, key: string, label: string): number {
  return parseNumber(text(fd, key), label);
}
export function optionalNumber(fd: FormData, key: string, label: string): number | null {
  return text(fd, key) === '' ? null : parseNumber(text(fd, key), label);
}
export function int(fd: FormData, key: string, label: string): number {
  const n = number(fd, key, label);
  if (!Number.isInteger(n)) throw new InputError(`${label} must be a whole number.`);
  return n;
}
export function code(fd: FormData, key: string): string {
  const c = text(fd, key);
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(c)) throw new InputError('Code must start with a letter and contain only lowercase letters, digits and "_" (2–40 characters).');
  return c;
}
export function required(fd: FormData, key: string, label: string): string {
  const v = text(fd, key);
  if (!v) throw new InputError(`${label} is required.`);
  return v;
}
