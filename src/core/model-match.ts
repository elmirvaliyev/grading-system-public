// How the ACTIVE grading model treats an attribute value (roadmap B4.2): the same index and the same
// comparison the engine uses (compileModel → optionIndex, fold), so a form or an import says exactly
// what the calculation will do. Read-only; nothing here changes a result.
//
//   NOT_SCORED  no active ATTRIBUTE indicator reads this attribute
//   MATCHED     an active option matches (coefficient as the engine will use it; may be 0)
//   NO_OPTION   no active option matches: the engine scores this indicator 0 ("not in the option list")

import { compileModel } from '@/engine/engine';
import { fold } from '@/engine/expression';
import type { ModelDefinition, PositionAttribute } from '@/engine/types';

export type OptionStatus = { kind: 'NOT_SCORED' } | { kind: 'MATCHED'; coefficient: number } | { kind: 'NO_OPTION' };

type Node = { def: { kind: string; sourceType: string; attributeKey?: string | null }; children: Node[]; optionIndex: Map<string, number> };

/** A matcher for one attribute of a model; build it once per page or import, call it per value. */
export function attributeMatcher(model: ModelDefinition | null, attribute: PositionAttribute): (value: string) => OptionStatus {
  if (!model) return () => ({ kind: 'NOT_SCORED' });
  let cm: ReturnType<typeof compileModel>;
  try { cm = compileModel(model); } catch { return () => ({ kind: 'NOT_SCORED' }); } // a model that does not compile scores nothing
  const nodes: Node[] = [];
  const walk = (n: Node) => { if (n.def.kind === 'INDICATOR' && n.def.sourceType === 'ATTRIBUTE' && n.def.attributeKey === attribute) nodes.push(n); n.children.forEach(walk); };
  if (cm.root) walk(cm.root as unknown as Node);
  if (!nodes.length) return () => ({ kind: 'NOT_SCORED' });
  return (value: string) => {
    // exactly the engine's lookup (src/engine/engine.ts, indicatorCoefficient)
    const hits = nodes.map((n) => n.optionIndex.get(fold(String(value))));
    if (hits.some((c) => c === undefined)) return { kind: 'NO_OPTION' };
    return { kind: 'MATCHED', coefficient: hits[0]! };
  };
}
