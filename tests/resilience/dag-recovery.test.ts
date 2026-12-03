import { describe, expect, it } from 'vitest';
import {
  collectRetryableFailedNodes,
  probeRetryableNodesWithConcurrency,
} from '../../src/lib/dag-recovery';
import { type DagNodeDescriptor } from '../../src/lib/omega-wildcards';

describe('DAG Recovery — Retryable Failed Nodes & Bounded Concurrency', () => {
  const sampleDag: DagNodeDescriptor[] = [
    {
      id: 'sync.crm.push',
      type: 'connector',
      state: 'failed',
      tags: ['external-io'],
      metadata: { retryCount: 1 },
    },
    {
      id: 'sync.crm.exhausted',
      type: 'connector',
      state: 'failed',
      tags: ['external-io'],
      metadata: { retryCount: 3 },
    },
    {
      id: 'sync.quarantine.hold',
      type: 'connector',
      state: 'failed',
      tags: ['external-io', 'quarantined'],
      metadata: { retryCount: 0 },
    },
    {
      id: 'sync.crm.pull',
      type: 'connector',
      state: 'completed',
      metadata: { retryCount: 0 },
    },
  ];

  it('collects only failed nodes within maxRetries and outside blockedTags', () => {
    const candidates = collectRetryableFailedNodes(sampleDag, {
      pattern: 'sync.**<connector>@failed',
      delimiter: '.',
      policy: {
        maxRetries: 3,
        blockedTags: ['quarantined'],
      },
    });

    expect(candidates.map((c) => c.node.id)).toEqual(['sync.crm.push']);
    expect(candidates[0].retryCount).toBe(1);
  });

  it('bounds concurrent probe execution while preserving result order', async () => {
    const extraFailed: DagNodeDescriptor[] = [
      { id: 'jobs.w1', state: 'failed', metadata: { retryCount: 0 } },
      { id: 'jobs.w2', state: 'failed', metadata: { retryCount: 0 } },
      { id: 'jobs.w3', state: 'failed', metadata: { retryCount: 0 } },
      { id: 'jobs.w4', state: 'failed', metadata: { retryCount: 0 } },
    ];

    const candidates = collectRetryableFailedNodes(extraFailed, {
      policy: { maxRetries: 2 },
    });

    let active = 0;
    let peakActive = 0;

    const outcomes = await probeRetryableNodesWithConcurrency(
      candidates,
      async (cand) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return {
          nodeId: cand.node.id,
          eligible: true,
          reason: 'transient-error-cleared',
        };
      },
      2,
    );

    expect(peakActive).toBeLessThanOrEqual(2);
    expect(outcomes.map((o) => o.nodeId)).toEqual([
      'jobs.w1',
      'jobs.w2',
      'jobs.w3',
      'jobs.w4',
    ]);
  });
});
