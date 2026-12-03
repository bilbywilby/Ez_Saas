export type FanInPolicy = 'all' | 'any' | 'first' | 'reduce';

export interface FanInNodeRecord {
  state: string;
  output?: unknown;
}

export interface FanInMergeSpec {
  parents: string[];
  policy: FanInPolicy;
  min?: number;
  doneStates?: ReadonlySet<string>;
}

export interface FanInResult {
  ready: boolean;
  outputs?: Record<string, unknown>;
  error?: string;
}

export function evaluateMerge(
  mergeNode: FanInMergeSpec,
  allNodes: ReadonlyMap<string, FanInNodeRecord>,
): FanInResult {
  const doneStates = mergeNode.doneStates ?? new Set<string>(['completed']);
  const entries = mergeNode.parents.map((id) => ({
    id,
    node: allNodes.get(id),
  }));

  const done = entries.filter((e) => e.node !== undefined && doneStates.has(e.node.state));
  const failed = entries.filter((e) => e.node?.state === 'failed');

  switch (mergeNode.policy) {
    case 'all': {
      if (failed.length > 0) {
        return { ready: false, error: `parent failed: ${failed[0]!.id}` };
      }
      if (done.length === mergeNode.parents.length) {
        return {
          ready: true,
          outputs: Object.fromEntries(done.map((e) => [e.id, e.node!.output])),
        };
      }
      return { ready: false };
    }
    case 'any': {
      const min = mergeNode.min ?? 1;
      if (done.length >= min) {
        return {
          ready: true,
          outputs: Object.fromEntries(done.map((e) => [e.id, e.node!.output])),
        };
      }
      if (entries.length - failed.length < min) {
        return { ready: false, error: 'quorum impossible' };
      }
      return { ready: false };
    }
    case 'first': {
      if (done.length > 0) {
        const first = done[0]!;
        return { ready: true, outputs: { [first.id]: first.node!.output } };
      }
      if (failed.length === entries.length) {
        return { ready: false, error: 'all parents failed' };
      }
      return { ready: false };
    }
    case 'reduce': {
      if (done.length === mergeNode.parents.length && mergeNode.parents.length > 0) {
        const targetId = mergeNode.parents[0]!;
        return {
          ready: true,
          outputs: { [targetId]: done.map((e) => e.node!.output) },
        };
      }
      return { ready: false };
    }
  }
}
