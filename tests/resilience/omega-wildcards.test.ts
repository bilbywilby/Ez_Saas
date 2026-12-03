import { describe, expect, it } from 'vitest';
import {
  compileBranchPattern,
  type DagNodeDescriptor,
  matchNamedRoute,
  matchNodePattern,
  type NodePredicate,
  selectMatchingNodes,
} from '../../src/lib/omega-wildcards';

describe('Omega Wildcards — Named Capture Parameters', () => {
  it('extracts named parameters from slash-delimited workflow routes', () => {
    const res = matchNamedRoute(
      'tenants/:tenantId/workflows/:workflowId/steps/:stepId',
      'tenants/acme/workflows/wf_42/steps/validate_invoice',
    );

    expect(res).toEqual({
      matched: true,
      params: {
        tenantId: 'acme',
        workflowId: 'wf_42',
        stepId: 'validate_invoice',
      },
    });
  });

  it('does not allow a single parameter capture to cross the delimiter', () => {
    const res = matchNamedRoute('tenants/:tenantId/runs', 'tenants/acme/extra/runs');
    expect(res).toEqual({ matched: false, params: {} });
  });

  it('escapes literal dots in route segments instead of treating them as regex any-char', () => {
    expect(matchNamedRoute('api.v1/jobs/:jobId', 'api.v1/jobs/99').matched).toBe(true);
    expect(matchNamedRoute('apiXv1/jobs/:jobId', 'api.v1/jobs/99').matched).toBe(false);
  });
});

describe('Omega Wildcards — Recursive Branch Globbing (**)', () => {
  const sampleNodes: DagNodeDescriptor[] = [
    { id: 'auth', type: 'group' },
    { id: 'auth.login', type: 'handler' },
    { id: 'auth.mfa.sms.send', type: 'connector' },
    { id: 'billing.invoice.create', type: 'handler' },
    { id: 'billing.invoice.retry', type: 'retry' },
    { id: 'billing.payout.settled.retry', type: 'retry' },
  ];

  it('matches root branch and nested descendants with trailing ".**"', () => {
    const compiled = compileBranchPattern('auth.**', '.');
    const matchedIds = sampleNodes
      .filter((n) => compiled.regex.test(n.id))
      .map((n) => n.id);

    expect(matchedIds).toEqual(['auth', 'auth.login', 'auth.mfa.sms.send']);
  });

  it('matches zero or more intermediate segments with infix ".**."', () => {
    const matched = selectMatchingNodes(sampleNodes, {
      pattern: 'billing.**.retry',
      delimiter: '.',
    });

    expect(matched.map((n) => n.id)).toEqual([
      'billing.invoice.retry',
      'billing.payout.settled.retry',
    ]);
  });

  it('keeps single-star "*" scoped to a single segment', () => {
    const singleHop = selectMatchingNodes(sampleNodes, {
      pattern: 'auth.*',
      delimiter: '.',
    });

    expect(singleHop.map((n) => n.id)).toEqual(['auth.login']);
  });
});

describe('Omega Wildcards — Typed Node Constraints (*<type>)', () => {
  const typedNodes: DagNodeDescriptor[] = [
    { id: 'ingest.webhook_stripe', type: 'webhook' },
    { id: 'ingest.webhook_github', type: 'webhook' },
    { id: 'ingest.webhook_mock', type: 'test_stub' },
    { id: 'ledger.commit_entry', type: 'ledger_write' },
  ];

  it('matches nodes only when both path/name and node.type match', () => {
    const webhooks = selectMatchingNodes(typedNodes, {
      pattern: 'ingest.webhook_*<webhook>',
      delimiter: '.',
    });

    expect(webhooks.map((n) => n.id)).toEqual([
      'ingest.webhook_stripe',
      'ingest.webhook_github',
    ]);
  });

  it('rejects nodes when name matches but node.type differs', () => {
    const matched = matchNodePattern(typedNodes[2], {
      pattern: 'ingest.webhook_*<webhook>',
      delimiter: '.',
    });

    expect(matched).toBe(false);
  });
});

describe('Omega Wildcards — Predicate Wildcards', () => {
  interface PolicyContext {
    maxAllowedWeight: number;
    blockedTags: readonly string[];
  }

  const candidateNodes: DagNodeDescriptor[] = [
    {
      id: 'sync.crm',
      type: 'connector',
      weight: 25,
      state: 'pending',
      tags: ['external-io'],
    },
    {
      id: 'sync.audit',
      type: 'connector',
      weight: 40,
      state: 'skipped',
      tags: ['external-io'],
    },
    {
      id: 'sync.quarantine',
      type: 'connector',
      weight: 30,
      state: 'pending',
      tags: ['external-io', 'quarantined'],
    },
    {
      id: 'sync.cache_warm',
      type: 'connector',
      weight: 5,
      state: 'pending',
      tags: ['cache'],
    },
  ];

  it('evaluates typed predicate functions against node properties and context', () => {
    const highWeightActiveIo: NodePredicate<PolicyContext> = (node, ctx) => {
      const weight = node.weight ?? 0;
      const tags = node.tags ?? [];
      const hasBlockedTag = tags.some((t) => ctx.blockedTags.includes(t));

      return (
        weight >= ctx.maxAllowedWeight &&
        node.state !== 'skipped' &&
        !hasBlockedTag
      );
    };

    const selected = selectMatchingNodes(candidateNodes, {
      pattern: 'sync.**<connector>',
      delimiter: '.',
      predicate: highWeightActiveIo,
      context: {
        maxAllowedWeight: 20,
        blockedTags: ['quarantined'],
      },
    });

    expect(selected.map((n) => n.id)).toEqual(['sync.crm']);
  });
});
