import { describe, expect, it } from 'vitest';
import { evaluate, evaluateNumber, ExpressionError, parse, validate } from '@/engine/expression';

const run = (src: string, vars: Record<string, number | string> = {}) => evaluate(parse(src), { vars });

describe('expression language', () => {
  it('arithmetic, precedence and percent', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('-2 * 3 + 10 / 4')).toBe(-3.5);
    expect(run('30%')).toBe(0.3);
    expect(run('200 * 15%')).toBe(30);
  });

  it('comparisons and logic', () => {
    expect(run('IF(a >= 10, 1, 2)', { a: 10 })).toBe(1);
    expect(run('IF(AND(a > 1, OR(b = 0, b = 5)), 7, 9)', { a: 2, b: 5 })).toBe(7);
    expect(run('MIN(3, 1, 2) + MAX(3, 1, 2) + SUM(1, 2, 3) + ROUND(2.345, 2)')).toBe(1 + 3 + 6 + 2.35);
  });

  it('text comparison is case-insensitive, like Excel', () => {
    expect(run('IF(t = "şöbə", 1, 0)', { t: 'ŞÖBƏ' })).toBe(1);
    expect(run('IF(t <> "x", 1, 0)', { t: 'X' })).toBe(0);
  });

  it('IF is lazy, so a guarded division is safe', () => {
    expect(run('IF(g = 0, 0, 10 / g)', { g: 0 })).toBe(0);
    expect(() => run('10 / g', { g: 0 })).toThrow(ExpressionError);
  });

  it('rejects anything outside the whitelist', () => {
    expect(validate('a + b', ['a'])).toEqual(['Unknown name "b"']);
    expect(validate('EVAL("x")', [])).toEqual(['Function EVAL is not allowed']);
    expect(validate('a +', ['a']).length).toBe(1);
    for (const bad of ['process.exit()', 'a; b', 'x => x', '`x`', 'a[0]', '{}', 'new Date()']) expect(() => parse(bad)).toThrow(ExpressionError);
    expect(() => evaluateNumber(parse('constructor'), { vars: {} })).toThrow(ExpressionError);
  });

  it('host functions receive evaluated arguments', () => {
    expect(evaluate(parse('COEF("A") * 2'), { vars: {}, funcs: { COEF: ([l]) => (l === 'A' ? 0.5 : 0) } })).toBe(1);
  });
});
