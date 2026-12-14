// "Visible if" conditions of configurable fields. Pure, so the browser form and the server use the
// same rule; the expression goes through the safe parser (no code is executed).

import { evaluate, parse, type Value } from '@/engine/expression';

type Data = Record<string, string | number | boolean | string[] | null | undefined>;

/** True when the field has no condition, the condition holds, or the condition cannot be evaluated. */
export function isVisible(field: { visibleIf?: string | null }, data: Data): boolean {
  if (!field.visibleIf) return true;
  try {
    const vars: Record<string, Value> = {};
    for (const [k, v] of Object.entries(data)) vars[k] = Array.isArray(v) ? v.join(',') : v ?? '';
    // fields that have no value yet read as empty text
    const lenient = new Proxy(vars, { get: (t, p: string) => (p in t ? t[p] : '') });
    return Boolean(evaluate(parse(field.visibleIf), { vars: lenient }));
  } catch {
    return true;
  }
}
