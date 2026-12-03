import {
  type DagNodeDescriptor,
  type NodePredicate,
  selectMatchingNodes,
} from './omega-wildcards.ts';

export interface RetryPolicyContext {
  maxRetries: number;
  blockedTags?: readonly string[];
  customPredicate?: NodePredicate<RetryPolicyContext>;
}

export interface RetryableNodeCandidate {
  node: DagNodeDescriptor;
  retryCount: number;
  maxRetries: number;
}

export type RecoveryProbeResult =
  | { nodeId: string; eligible: true; reason: string }
  | { nodeId: string; eligible: false; reason: string };

export type RecoveryProbeFn = (
  candidate: RetryableNodeCandidate,
  signal?: AbortSignal,
) => Promise<RecoveryProbeResult>;

function getRetryCount(node: DagNodeDescriptor): number {
  const raw = node.metadata?.retryCount;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

export function collectRetryableFailedNodes(
  nodes: readonly DagNodeDescriptor[],
  options: {
    pattern?: string;
    delimiter?: string;
    policy: RetryPolicyContext;
  },
): RetryableNodeCandidate[] {
  const pattern = options.pattern ?? '**@failed';
  const delimiter = options.delimiter ?? '.';
  const blockedTags = options.policy.blockedTags ?? [];

  const retryablePredicate: NodePredicate<RetryPolicyContext> = (node, ctx) => {
    if (node.state !== 'failed') {
      return false;
    }

    const attempts = getRetryCount(node);
    if (attempts >= ctx.maxRetries) {
      return false;
    }

    const tags = node.tags ?? [];
    if (blockedTags.length > 0 && tags.some((tag) => blockedTags.includes(tag))) {
      return false;
    }

    if (ctx.customPredicate && !ctx.customPredicate(node, ctx)) {
      return false;
    }

    return true;
  };

  const matchedNodes = selectMatchingNodes(nodes, {
    pattern,
    delimiter,
    predicate: retryablePredicate,
    context: options.policy,
  });

  return matchedNodes.map((node) => ({
    node,
    retryCount: getRetryCount(node),
    maxRetries: options.policy.maxRetries,
  }));
}

export async function probeRetryableNodesWithConcurrency(
  candidates: readonly RetryableNodeCandidate[],
  probe: RecoveryProbeFn,
  concurrency = 3,
  signal?: AbortSignal,
): Promise<RecoveryProbeResult[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be an integer greater than or equal to 1; got ${concurrency}`);
  }

  if (candidates.length === 0) {
    return [];
  }

  const results: RecoveryProbeResult[] = new Array(candidates.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, candidates.length);

  async function worker(): Promise<void> {
    while (true) {
      if (signal?.aborted) {
        return;
      }
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= candidates.length) {
        return;
      }
      results[currentIndex] = await probe(candidates[currentIndex], signal);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results.filter((entry): entry is RecoveryProbeResult => entry !== undefined);
}
