//HR tests/resilience/validator-wildcards.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  workflowRows: [] as Array<Record<string, unknown>>,
  secretRows: [] as Array<{ key: string }>,
  nodeRows: [] as Array<{ id: string; type: string; config: unknown; order: number }>,
  inArrayArg: null as unknown,
  secretWhereArg: null as unknown,
}));

vi.mock('drizzle-orm', () => ({
  and: vi.fn((...conditions: unknown[]) => ({ op: 'and', conditions })),
  eq: vi.fn((col: unknown, val: unknown) => ({ op: 'eq', col, val })),
  inArray: vi.fn((col: unknown, vals: unknown[]) => {
    mockState.inArrayArg = vals;
    return { op: 'inArray', col, vals };
  }),
}));

vi.mock('@/lib/schema', () => ({
  workflows: { __table: 'workflows', id: 'workflows.id', tenantId: 'workflows.tenantId' },
  nodes: { __table: 'nodes', workflowId: 'nodes.workflowId', order: 'nodes.order' },
  workflowSecrets: {
    __table: 'workflow_secrets',
    key: 'workflowSecrets.key',
    tenantId: 'workflowSecrets.tenantId',
  },
}));

vi.mock('@/lib/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn((table: { __table?: string }) => ({
        where: vi.fn((whereArg: unknown) => {
          if (table.__table === 'workflow_secrets') mockState.secretWhereArg = whereArg;
          return {
            limit: vi.fn(async () => mockState.workflowRows),
            then: (
              onF: (v: unknown) => unknown,
              onR: (r: unknown) => unknown,
            ) =>
              Promise.resolve(
                table.__table === 'workflow_secrets'
                  ? mockState.secretRows
                  : mockState.workflowRows,
              ).then(onF, onR),
          };
        }),
      })),
    })),
    query: {
      nodes: {
        findMany: vi.fn(async () => mockState.nodeRows),
      },
    },
  },
}));

import { ResilienceValidator } from '@/lib/resilience/validator';

const flatten = (c: unknown): unknown[] => {
  const cond = c as { conditions?: unknown[] };
  return cond?.conditions ? cond.conditions.flatMap(flatten) : [c];
};

describe('ResilienceValidator wildcards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.workflowRows = [{ id: 'wf-1' }];
    mockState.secretRows = [];
    mockState.nodeRows = [
      { id: 'n-in', type: 'INPUT', config: { next: ['n-out'] }, order: 1 },
      { id: 'n-out', type: 'OUTPUT', config: { next: [] }, order: 2 },
    ];
    mockState.inArrayArg = null;
    mockState.secretWhereArg = null;
  });

  it('W4: extracts adjacent tokens and deduplicates repeats in one batched query', async () => {
    mockState.nodeRows = [
      {
        id: 'n-1',
        type: 'AI_TRANSFORM',
        config: {
          auth: '{{TENANT_SECRET_A}}{{TENANT_SECRET_A}}{{TENANT_SECRET_B}}',
          next: [],
        },
        order: 1,
      },
    ];
    mockState.secretRows = [{ key: 'TENANT_SECRET_A' }, { key: 'TENANT_SECRET_B' }];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    expect(report.passed).toBe(true);
    expect(report.checks.secrets).toBe(true);
    expect(report.details.missingSecrets).toEqual([]);
    // Deduplication proven by exact membership: A appears once despite two occurrences.
    const keys = [...(mockState.inArrayArg as string[])];
    expect(keys.filter((k) => k === 'TENANT_SECRET_A')).toHaveLength(1);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('W4b: near-miss placeholders (lowercase/hyphenated) fail closed as suspect tokens', async () => {
    // Grammar boundary established by probe: the validator extracts ALL {{...}}
    // placeholders, flags non-canonical ones (case-sensitive {{TENANT_SECRET_\w+}})
    // as suspectTokens, and fails closed BEFORE any vault query.
    mockState.nodeRows = [
      {
        id: 'n-1',
        type: 'WEBHOOK',
        config: {
          token: '{{tenant_secret_foo}} and {{TENANT_SECRET-BAR}} and {{}}',
          next: [],
        },
        order: 1,
      },
    ];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    expect(report.passed).toBe(false);
    expect(report.checks.secrets).toBe(false);
    expect(report.details.suspectTokens).toEqual(['tenant_secret_foo', 'TENANT_SECRET-BAR']);
    expect(report.error).toContain('Non-canonical secret token');
    // Blocked before lookup: empty braces ignored, no vault query issued.
    expect(mockState.inArrayArg).toBeNull();
  });

  it('W3/W4c: malformed JSON config containing a secret token fails gracefully, never throws', async () => {
    mockState.nodeRows = [
      {
        id: 'n-bad',
        type: 'AI_TRANSFORM',
        config: '{bad json with {{TENANT_SECRET_X}} inside',
        order: 1,
      },
    ];

    let report;
    expect(() => ResilienceValidator.validate('wf-1', 'tenant-a')).not.toThrow();
    report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    expect(report.passed).toBe(false);
    expect(report.details.malformedConfigs).toEqual(['n-bad']);
    expect(report.error).toContain('Malformed node configs');
  });

  it('W5: vault query is scoped by tenantId AND key — foreign-tenant rows cannot satisfy it', async () => {
    mockState.nodeRows = [
      {
        id: 'n-1',
        type: 'WEBHOOK',
        config: { token: '{{TENANT_SECRET_API_TOKEN}}', next: [] },
        order: 1,
      },
    ];
    // Simulated tenant-scoped lookup result: the key exists ONLY under tenant-b.
    mockState.secretRows = [];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    const conds = flatten(mockState.secretWhereArg);
    expect(
      conds.some(
        (c) =>
          (c as { op?: string }).op === 'eq' &&
          String((c as { col?: unknown }).col).endsWith('tenantId') &&
          (c as { val?: unknown }).val === 'tenant-a',
      ),
    ).toBe(true);
    expect(
      conds.some(
        (c) =>
          (c as { op?: string }).op === 'inArray' &&
          ((c as { vals?: unknown[] }).vals ?? []).includes('TENANT_SECRET_API_TOKEN'),
      ),
    ).toBe(true);
    expect(report.passed).toBe(false);
    expect(report.details.missingSecrets).toEqual(['TENANT_SECRET_API_TOKEN']);
  });

  it('W6: exactly 5 AI_TRANSFORM nodes among mixed INPUT/OUTPUT/WEBHOOK/DELAY types pass', async () => {
    mockState.nodeRows = [
      { id: 'in', type: 'INPUT', config: { next: ['ai-1'] }, order: 1 },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `ai-${i + 1}`,
        type: 'AI_TRANSFORM',
        config: { next: i < 4 ? [`ai-${i + 2}`] : ['hook'] },
        order: i + 2,
      })),
      { id: 'hook', type: 'WEBHOOK', config: { next: ['delay'] }, order: 7 },
      { id: 'delay', type: 'DELAY', config: { next: ['out'] }, order: 8 },
      { id: 'out', type: 'OUTPUT', config: { next: [] }, order: 9 },
    ];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');
    expect(report.passed).toBe(true);
    expect(report.checks.limits).toBe(true);
    expect(report.details.aiNodeCount).toBe(5);
  });

  it('W6b: a 6th AI_TRANSFORM node fails with the Beta cap error', async () => {
    mockState.nodeRows = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `ai-${i + 1}`,
        type: 'AI_TRANSFORM',
        config: { next: i < 5 ? [`ai-${i + 2}`] : [] },
        order: i + 1,
      })),
    ];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');
    expect(report.passed).toBe(false);
    expect(report.checks.limits).toBe(false);
    expect(report.details.aiNodeCount).toBe(6);
    expect(report.error).toContain('Beta');
  });

  it('W6c: cycle error takes precedence when both cycle and cap violations exist', async () => {
    mockState.nodeRows = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `ai-${i + 1}`,
        type: 'AI_TRANSFORM',
        config: { next: i < 4 ? [`ai-${i + 2}`] : ['ai-1'] },
        order: i + 1,
      })),
    ];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');
    expect(report.passed).toBe(false);
    expect(report.checks.cycles).toBe(false);
    expect(report.checks.limits).toBe(false);
    expect(report.error).toContain('Cycle detected');
  });
});
