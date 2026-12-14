// The final score of a competency assessment (decision 4): SUM(score × weight) / SUM(weight), in exact decimal
// arithmetic — scores and weights are decimal texts, so the sums are exact and only the division is rounded, once,
// half away from zero to 2 decimals for display. An unanswered competency is never counted as 0: the score of an
// incomplete assessment is not computed at all.

/** A finite decimal as an integer and a power of ten: value = int / 10^scale. */
interface Dec { int: bigint; scale: number }

const DEC = /^-?\d+(\.\d+)?$/;
function parse(s: string): Dec {
  if (!DEC.test(s)) throw new Error(`"${s}" is not a decimal number`);
  const neg = s.startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  const int = BigInt(i + f);
  return { int: neg ? -int : int, scale: f.length };
}
const pow10 = (n: number) => 10n ** BigInt(n);
const mul = (a: Dec, b: Dec): Dec => ({ int: a.int * b.int, scale: a.scale + b.scale });
function add(a: Dec, b: Dec): Dec {
  const scale = Math.max(a.scale, b.scale);
  return { int: a.int * pow10(scale - a.scale) + b.int * pow10(scale - b.scale), scale };
}
/** The shortest exact text of a decimal ("2.50" → "2.5", "3.0" → "3"). */
export function text(d: Dec): string {
  const neg = d.int < 0n;
  const digits = (neg ? -d.int : d.int).toString().padStart(d.scale + 1, '0');
  let int = digits.slice(0, digits.length - d.scale), frac = d.scale ? digits.slice(-d.scale) : '';
  frac = frac.replace(/0+$/, '');
  int = int.replace(/^0+(?=\d)/, '');
  const out = frac ? `${int}.${frac}` : int;
  return neg && out !== '0' ? `-${out}` : out;
}

/** a / b rounded half away from zero to `places` decimals, with exactly that many decimals ("3.5" / "1" → "3.50"). */
export function divideRounded(a: string, b: string, places = 2): string {
  const x = parse(a), y = parse(b);
  if (y.int === 0n) throw new Error('division by zero');
  // x / y = (x.int · 10^y.scale) / (y.int · 10^x.scale); shifted by 10^places before the integer division
  let n = x.int * pow10(y.scale + places), d = y.int * pow10(x.scale);
  if (d < 0n) { n = -n; d = -d; }
  const neg = n < 0n, abs = neg ? -n : n;
  let q = abs / d;
  if ((abs % d) * 2n >= d) q += 1n;
  const digits = q.toString().padStart(places + 1, '0');
  const out = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return neg && q !== 0n ? `-${out}` : out;
}

export interface ScoreLine { score: string | null; weight: string }
export type ScoreResult = { complete: true; weightedSum: string; weightSum: string; finalScore: string } | { complete: false; missing: number };

/** Σ score × weight and Σ weight over the lines; incomplete when any line has no answer (nothing is counted as 0). */
export function finalScore(lines: ScoreLine[]): ScoreResult {
  const missing = lines.filter((l) => l.score === null).length;
  if (missing || !lines.length) return { complete: false, missing: missing || 0 };
  let ws: Dec = { int: 0n, scale: 0 }, w: Dec = { int: 0n, scale: 0 };
  for (const l of lines) {
    const weight = parse(l.weight);
    if (weight.int <= 0n) throw new Error('a weight is positive');
    ws = add(ws, mul(parse(l.score!), weight));
    w = add(w, weight);
  }
  return { complete: true, weightedSum: text(ws), weightSum: text(w), finalScore: divideRounded(text(ws), text(w), 2) };
}

/** a − b exactly, as text with its sign ("+0.25", "-1", "0"): for comparing two scores of the same scale (G3). */
export function difference(a: string, b: string): string {
  const x = parse(a), y = parse(b);
  const d = add(x, { int: -y.int, scale: y.scale });
  const s = text(d);
  return d.int > 0n ? `+${s}` : s;
}
