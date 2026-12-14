// Controlled expression language for admin-defined rules.
// Hand-written parser and evaluator: no eval, no access to anything except the supplied
// variables and the whitelisted functions below.

export type Value = number | string | boolean;

export type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'var'; name: string }
  | { t: 'neg'; arg: Node }
  | { t: 'bin'; op: string; l: Node; r: Node }
  | { t: 'call'; name: string; args: Node[] };

export class ExpressionError extends Error {}

type Token = { k: 'num' | 'str' | 'id' | 'op' | 'end'; v: string; pos: number };

const OPS = ['<=', '>=', '<>', '+', '-', '*', '/', '%', '(', ')', ',', '=', '<', '>'];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new ExpressionError(`Invalid number at position ${i + 1}`);
      out.push({ k: 'num', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      let j = i + 1, s = '';
      for (;;) {
        if (j >= src.length) throw new ExpressionError('Unterminated text literal');
        if (src[j] === '"') {
          if (src[j + 1] === '"') { s += '"'; j += 2; continue; }
          break;
        }
        s += src[j++];
      }
      out.push({ k: 'str', v: s, pos: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: 'id', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExpressionError(`Unexpected character "${c}" at position ${i + 1}`);
    out.push({ k: 'op', v: op, pos: i });
    i += op.length;
  }
  out.push({ k: 'end', v: '', pos: src.length });
  return out;
}

export function parse(src: string): Node {
  if (src.length > 2000) throw new ExpressionError('Expression is too long');
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek().k === 'op' && peek().v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExpressionError(`Expected "${v}" at position ${peek().pos + 1}`);
    p++;
  };

  function comparison(): Node {
    let l = additive();
    while (peek().k === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
      const op = toks[p++].v;
      l = { t: 'bin', op, l, r: additive() };
    }
    return l;
  }
  function additive(): Node {
    let l = multiplicative();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v;
      l = { t: 'bin', op, l, r: multiplicative() };
    }
    return l;
  }
  function multiplicative(): Node {
    let l = unary();
    while (isOp('*') || isOp('/')) {
      const op = toks[p++].v;
      l = { t: 'bin', op, l, r: unary() };
    }
    return l;
  }
  function unary(): Node {
    if (isOp('-')) { p++; return { t: 'neg', arg: unary() }; }
    if (isOp('+')) { p++; return unary(); }
    let n = primary();
    // postfix percent: 30% = 0.3
    while (isOp('%')) { p++; n = { t: 'bin', op: '/', l: n, r: { t: 'num', v: 100 } }; }
    return n;
  }
  function primary(): Node {
    const tk = toks[p++];
    if (tk.k === 'num') return { t: 'num', v: Number(tk.v) };
    if (tk.k === 'str') return { t: 'str', v: tk.v };
    if (tk.k === 'id') {
      if (isOp('(')) {
        p++;
        const args: Node[] = [];
        if (!isOp(')')) {
          do { args.push(comparison()); } while (isOp(',') && ++p);
        }
        expect(')');
        return { t: 'call', name: tk.v.toUpperCase(), args };
      }
      return { t: 'var', name: tk.v };
    }
    if (tk.k === 'op' && tk.v === '(') {
      const n = comparison();
      expect(')');
      return n;
    }
    throw new ExpressionError(tk.k === 'end' ? 'Unexpected end of expression' : `Unexpected "${tk.v}" at position ${tk.pos + 1}`);
  }

  const ast = comparison();
  if (peek().k !== 'end') throw new ExpressionError(`Unexpected "${peek().v}" at position ${peek().pos + 1}`);
  return ast;
}

export interface Env {
  vars: Record<string, Value | null | undefined>;
  // extra functions supplied by the engine (e.g. COEF); receive already-evaluated arguments
  funcs?: Record<string, (args: Value[]) => Value>;
}

// Excel compares text case-insensitively; so do we.
export const fold = (s: string) => s.toUpperCase();

function num(v: Value, what: string): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new ExpressionError(`${what} expects a number but got text "${v}"`);
}
const truthy = (v: Value) => (typeof v === 'string' ? v !== '' : Boolean(v));

export const BUILTINS = ['IF', 'AND', 'OR', 'NOT', 'MIN', 'MAX', 'SUM', 'ABS', 'ROUND'];

export function evaluate(n: Node, env: Env): Value {
  switch (n.t) {
    case 'num': return n.v;
    case 'str': return n.v;
    case 'var': {
      const v = env.vars[n.name];
      if (v === undefined) throw new ExpressionError(`Unknown name "${n.name}"`);
      return v === null ? '' : v;
    }
    case 'neg': return -num(evaluate(n.arg, env), 'Negation');
    case 'bin': {
      const l = evaluate(n.l, env), r = evaluate(n.r, env);
      switch (n.op) {
        case '+': return num(l, '+') + num(r, '+');
        case '-': return num(l, '-') - num(r, '-');
        case '*': return num(l, '*') * num(r, '*');
        case '/': {
          const d = num(r, '/');
          if (d === 0) throw new ExpressionError('Division by zero');
          return num(l, '/') / d;
        }
      }
      if (typeof l === 'string' || typeof r === 'string') {
        const a = fold(String(l)), b = fold(String(r));
        if (n.op === '=') return a === b;
        if (n.op === '<>') return a !== b;
        throw new ExpressionError(`Operator ${n.op} cannot compare text`);
      }
      const a = num(l, n.op), b = num(r, n.op);
      switch (n.op) {
        case '=': return a === b;
        case '<>': return a !== b;
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        case '>=': return a >= b;
      }
      throw new ExpressionError(`Unknown operator ${n.op}`);
    }
    case 'call': {
      // IF / AND / OR are lazy so a guarded branch (e.g. division) is not evaluated
      if (n.name === 'IF') {
        if (n.args.length < 2 || n.args.length > 3) throw new ExpressionError('IF needs 2 or 3 arguments');
        if (truthy(evaluate(n.args[0], env))) return evaluate(n.args[1], env);
        return n.args.length === 3 ? evaluate(n.args[2], env) : false;
      }
      if (n.name === 'AND') return n.args.every((a) => truthy(evaluate(a, env)));
      if (n.name === 'OR') return n.args.some((a) => truthy(evaluate(a, env)));
      const args = n.args.map((a) => evaluate(a, env));
      switch (n.name) {
        case 'NOT': return !truthy(args[0]);
        case 'MIN': return Math.min(...args.map((a) => num(a, 'MIN')));
        case 'MAX': return Math.max(...args.map((a) => num(a, 'MAX')));
        case 'SUM': return args.reduce<number>((s, a) => s + num(a, 'SUM'), 0);
        case 'ABS': return Math.abs(num(args[0], 'ABS'));
        case 'ROUND': {
          const f = 10 ** (args.length > 1 ? num(args[1], 'ROUND') : 0);
          return Math.round(num(args[0], 'ROUND') * f) / f;
        }
      }
      const fn = env.funcs?.[n.name];
      if (!fn) throw new ExpressionError(`Unknown function ${n.name}`);
      return fn(args);
    }
  }
}

export function evaluateNumber(n: Node, env: Env): number {
  return num(evaluate(n, env), 'Result');
}

/** Static check used when an administrator saves a formula. Returns a list of problems. */
export function validate(src: string, allowedVars: string[], extraFuncs: string[] = []): string[] {
  let ast: Node;
  try { ast = parse(src); } catch (e) { return [(e as Error).message]; }
  const errors = new Set<string>();
  const vars = new Set(allowedVars), funcs = new Set([...BUILTINS, ...extraFuncs]);
  const walk = (n: Node) => {
    if (n.t === 'var' && !vars.has(n.name)) errors.add(`Unknown name "${n.name}"`);
    if (n.t === 'neg') walk(n.arg);
    if (n.t === 'bin') { walk(n.l); walk(n.r); }
    if (n.t === 'call') {
      if (!funcs.has(n.name)) errors.add(`Function ${n.name} is not allowed`);
      n.args.forEach(walk);
    }
  };
  walk(ast);
  return [...errors];
}

export function referencedNames(src: string): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => {
    if (n.t === 'var') out.add(n.name);
    if (n.t === 'neg') walk(n.arg);
    if (n.t === 'bin') { walk(n.l); walk(n.r); }
    if (n.t === 'call') n.args.forEach(walk);
  };
  try { walk(parse(src)); } catch { /* invalid expressions reference nothing */ }
  return [...out];
}
