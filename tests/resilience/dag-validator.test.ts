import { describe, expect, it } from 'vitest';
import { DAGValidator } from '../../lib/resilience/dag-validator';

describe('DAGValidator', () => {
  it('passes an acyclic graph with valid edges', () => {
    const res = DAGValidator.analyze([
      { id: 'n1', config: { next: ['n2'] } },
      { id: 'n2', config: JSON.stringify({ next: [] }) },
    ]);
    expect(res.hasCycle).toBe(false);
    expect(res.danglingRefs).toEqual([]);
    expect(res.malformedConfigs).toEqual([]);
  });

  it('detects cycles and captures cyclePath', () => {
    const res = DAGValidator.analyze([
      { id: 'a', config: { next: ['b'] } },
      { id: 'b', config: { next: ['c'] } },
      { id: 'c', config: { next: ['a'] } },
    ]);
    expect(res.hasCycle).toBe(true);
    expect(res.cyclePath).toEqual(['a', 'b', 'c', 'a']);
  });

  it('flags dangling references and malformed JSON configs', () => {
    const res = DAGValidator.analyze([
      { id: 'n1', config: { next: ['missing_node'] } },
      { id: 'n2', config: '{bad-json' },
    ]);
    expect(res.danglingRefs).toEqual(['n1->missing_node']);
    expect(res.malformedConfigs).toEqual(['n2']);
  });
});
