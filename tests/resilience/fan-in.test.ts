import { describe, expect, it } from 'vitest';
import { evaluateMerge, type FanInNodeRecord } from '../../src/lib/fan-in';

interface FixtureNode {
  id: string;
  state: string;
  type?: string;
  retries?: number;
  parents?: string[];
  policy?: 'all' | 'any' | 'first' | 'reduce';
  min?: number;
  output?: unknown;
}

function toNodeMap(nodes: FixtureNode[]): Map<string, FanInNodeRecord> {
  const map = new Map<string, FanInNodeRecord>();
  for (const n of nodes) {
    map.set(n.id, { state: n.state, output: n.output });
  }
  return map;
}

describe('evaluateMerge against fixture-shaped node maps', () => {
  const baseNodes: FixtureNode[] = [
    {
      id: 'keystone.FOLD_MANIFEST.files.0.path',
      state: 'ready',
      type: 'field',
      retries: 0,
      output: 'manifest.json',
    },
    {
      id: 'keystone.HANDOVER.repository',
      state: 'ready',
      type: 'field',
      retries: 0,
      output: 'bilbywilby/Ez_Saas',
    },
    {
      id: 'keystone.fixture.failed_probe',
      state: 'failed',
      type: 'probe',
      retries: 0,
    },
  ];

  it('evaluates all policy with ready doneStates and reports failed parent id', () => {
    const map = toNodeMap(baseNodes);
    const doneStates = new Set(['ready', 'completed']);

    const readyMerge = evaluateMerge(
      {
        parents: ['keystone.FOLD_MANIFEST.files.0.path', 'keystone.HANDOVER.repository'],
        policy: 'all',
        doneStates,
      },
      map,
    );
    expect(readyMerge).toEqual({
      ready: true,
      outputs: {
        'keystone.FOLD_MANIFEST.files.0.path': 'manifest.json',
        'keystone.HANDOVER.repository': 'bilbywilby/Ez_Saas',
      },
    });

    const failedMerge = evaluateMerge(
      {
        parents: ['keystone.FOLD_MANIFEST.files.0.path', 'keystone.fixture.failed_probe'],
        policy: 'all',
        doneStates,
      },
      map,
    );
    expect(failedMerge).toEqual({
      ready: false,
      error: 'parent failed: keystone.fixture.failed_probe',
    });
  });

  it('evaluates any policy quorum and impossible quorum', () => {
    const map = toNodeMap(baseNodes);
    const doneStates = new Set(['ready', 'completed']);

    const met = evaluateMerge(
      {
        parents: ['keystone.FOLD_MANIFEST.files.0.path', 'keystone.fixture.failed_probe'],
        policy: 'any',
        min: 1,
        doneStates,
      },
      map,
    );
    expect(met.ready).toBe(true);

    const impossible = evaluateMerge(
      {
        parents: ['keystone.FOLD_MANIFEST.files.0.path', 'keystone.fixture.failed_probe'],
        policy: 'any',
        min: 2,
        doneStates,
      },
      map,
    );
    expect(impossible).toEqual({ ready: false, error: 'quorum impossible' });
  });

  it('evaluates first and reduce policies', () => {
    const map = toNodeMap(baseNodes);
    const doneStates = new Set(['ready', 'completed']);
    const parents = ['keystone.FOLD_MANIFEST.files.0.path', 'keystone.HANDOVER.repository'];

    const firstRes = evaluateMerge({ parents, policy: 'first', doneStates }, map);
    expect(firstRes).toEqual({
      ready: true,
      outputs: { 'keystone.FOLD_MANIFEST.files.0.path': 'manifest.json' },
    });

    const reduceRes = evaluateMerge({ parents, policy: 'reduce', doneStates }, map);
    expect(reduceRes).toEqual({
      ready: true,
      outputs: {
        'keystone.FOLD_MANIFEST.files.0.path': ['manifest.json', 'bilbywilby/Ez_Saas'],
      },
    });
  });
});
