//HR tests/resilience/dag-wildcards.test.ts
import { describe, expect, it } from 'vitest';
import { DAGValidator } from '@/lib/resilience/dag-validator';

describe('DAGValidator wildcards', () => {
  it('W1: passes reconvergent diamond (shared descendants are not cycles)', () => {
    const res = DAGValidator.analyze([
      { id: 'start', config: { next: ['a', 'b'] } },
      { id: 'a', config: { next: ['end'] } },
      { id: 'b', config: { next: ['end'] } },
      { id: 'end', config: { next: [] } },
    ]);
    expect(res.hasCycle).toBe(false);
    expect(res.danglingRefs).toEqual([]);
    expect(res.malformedConfigs).toEqual([]);
  });

  it('W1b: flags a self-loop as a true cycle with a two-element cyclePath', () => {
    const res = DAGValidator.analyze([
      { id: 'n1', config: { next: ['n1'] } },
    ]);
    expect(res.hasCycle).toBe(true);
    expect(res.cyclePath).toEqual(['n1', 'n1']);
  });

  it('W2: order-independent — forward references declared out of order pass cleanly', () => {
    // n1 references n3 before n3 is declared; analyzer works on the set, not order.
    const res = DAGValidator.analyze([
      { id: 'n1', config: { next: ['n3'] } },
      { id: 'n2', config: JSON.stringify({ next: ['n3'] }) },
      { id: 'n3', config: { next: [] } },
    ]);
    expect(res.hasCycle).toBe(false);
    expect(res.danglingRefs).toEqual([]);
  });

  it('W2b: flags edges pointing at nonexistent node IDs', () => {
    const res = DAGValidator.analyze([
      { id: 'nX', config: { next: ['ghost', 'also-missing'] } },
    ]);
    expect(res.hasCycle).toBe(false);
    expect(res.danglingRefs).toEqual(expect.arrayContaining(['nX->ghost', 'nX->also-missing']));
    expect(res.danglingRefs).toHaveLength(2);
  });

  it('W3: degenerate configs never throw — primitives/nulls yield no edges, bad JSON is flagged', () => {
    const res = DAGValidator.analyze([
      { id: 'num', config: 42 },
      { id: 'nil', config: null },
      { id: 'str-bad', config: '{bad json' },
      { id: 'obj-nonarray-next', config: { next: 'n1' } }, // non-array next is ignored, not fatal
    ]);
    expect(() => DAGValidator.analyze([])).not.toThrow();
    expect(res.malformedConfigs).toEqual(['num', 'nil', 'str-bad', 'obj-nonarray-next']);
    expect(res.danglingRefs).toEqual([]); // 'num'/'nil' contribute no targets
    expect(res.hasCycle).toBe(false);
  });

  it('W3b: non-string entries in next arrays are filtered, not fatal', () => {
    const res = DAGValidator.analyze([
      { id: 'n1', config: { next: ['real', 123, null, undefined] } },
      { id: 'real', config: { next: [] } },
    ]);
    expect(res.danglingRefs).toEqual([]);
    expect(res.hasCycle).toBe(false);
  });
});
