const nf = (min: number, max: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
const n0 = nf(0, 0), n2 = nf(2, 2), n4 = nf(0, 4);

type N = number | string | null | undefined;
const toNum = (v: N): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

export const fmtInt = (v: N) => { const n = toNum(v); return n === null ? '—' : n0.format(n); };
export const fmtScore = (v: N) => { const n = toNum(v); return n === null ? '—' : n2.format(n); };
export const fmtMoney = (v: N) => { const n = toNum(v); return n === null ? '—' : n2.format(n); };
export const fmtMoney0 = (v: N) => { const n = toNum(v); return n === null ? '—' : n0.format(n); };
/** A stored share (0.35) shown as a percentage (35%). */
export const fmtPct = (v: N, digits = 1) => { const n = toNum(v); return n === null ? '—' : `${nf(0, digits).format(n * 100)}%`; };
export const fmtSignedPct = (v: N, digits = 1) => { const n = toNum(v); return n === null ? '—' : `${n > 0 ? '+' : ''}${nf(digits, digits).format(n * 100)}%`; };
/** Coefficients and weights: up to 4 decimals, no trailing zeros. */
export const fmtCoef = (v: N) => { const n = toNum(v); return n === null ? '—' : n4.format(n); };
export const fmtDate = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : '—');
export const fmtDateTime = (d: Date | string) => new Date(d).toISOString().slice(0, 16).replace('T', ' ');

/** Date and time with seconds in a time zone, e.g. "06.10.2026 15:42:18" (Asia/Baku). Stored values are UTC. */
export function fmtZoned(d: Date | string, timeZone: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(d)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { date: `${p.day}.${p.month}.${p.year}`, time: `${p.hour}:${p.minute}:${p.second}` };
}
