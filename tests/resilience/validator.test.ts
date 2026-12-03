//HR tests/resilience/validator.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  workflowRows: [] as Array<{ id: string }>,
  nodeRows: [] as Array<{ id: string; type: string; config: unknown; order: number }>,
  secretRows: [] as Array<{ key: string }>,
  selectCalls: [] as Array<{ table: unknown; whereArg: unknown }>,
  inArrayArg: null as unknown,
  findManyArg: null as unknown,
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

vi.mock('@/lib/db', () => {
  const makeSelectChain = (rowsProvider: () => unknown[]) => ({
    from: vi.fn((table: unknown) => ({
      where: vi.fn((whereArg: unknown) => {
        mockState.selectCalls.push({ table, whereArg });
        return {
          limit: vi.fn(async () => rowsProvider()),
          then: undefined,
          [Symbol.asyncIterator]: undefined,
          // Supports both `.limit(1)` and direct `await ...from().where()`
          thenable: undefined,
          // Vitest/Promise resolution
          [Symbol.toStringTag]: 'SelectBuilder',
          catch: () => Promise.resolve(rowsProvider()),
          finally: (cb: () => void) => Promise.resolve(rowsProvider()).finally(cb),
          // Make the where-result directly awaitable for `workflowSecrets` query
          resolveRows: () => Promise.resolve(rowsProvider()),
        };
      }),
    })),
  });

  // Override `where` so `await db.select(...).from(workflowSecrets).where(...)` resolves `secretRows`
  const db = {
    select: vi.fn((_fields: unknown) => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn((whereArg: unknown) => {
          mockState.selectCalls.push({ table, whereArg });
          const queryObj = {
            limit: vi.fn(async () => mockState.workflowRows),
            then: (
              onFulfilled?: (value: unknown) => unknown,
              onRejected?: (reason: unknown) => unknown,
            ) => Promise.resolve(mockState.secretRows).then(onFulfilled, onRejected),
          };
          return queryObj;
        }),
      })),
    })),
    query: {
      nodes: {
        findMany: vi.fn(async (arg: unknown) => {
          mockState.findManyArg = arg;
          return mockState.nodeRows;
        }),
      },
    },
  };

  return { db };
});

import { ResilienceValidator, WorkflowNotFoundError } from '../../lib/resilience/validator';

describe('ResilienceValidator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.workflowRows = [{ id: 'wf-1' }];
    mockState.nodeRows = [
      { id: 'n-start', type: 'INPUT', config: { next: ['n-end'] }, order: 1 },
      { id: 'n-end', type: 'OUTPUT', config: { next: [] }, order: 2 },
    ];
    mockState.secretRows = [];
    mockState.selectCalls = [];
    mockState.inArrayArg = null;
    mockState.findManyArg = null;
  });

  it('throws WorkflowNotFoundError when workflow does not belong to tenant', async () => {
    mockState.workflowRows = [];

    await expect(ResilienceValidator.validate('wf-1', 'tenant-other')).rejects.toThrow(
      WorkflowNotFoundError,
    );
    expect(mockState.findManyArg).toBeNull();
    expect(mockState.inArrayArg).toBeNull();
  });

  it('verifies extracted secrets in a single batched vault query', async () => {
    mockState.nodeRows = [
      {
        id: 'n-1',
        type: 'AI_TRANSFORM',
        config: {
          prompt: 'Use {{TENANT_SECRET_OPENAI_KEY}} and repeat {{TENANT_SECRET_OPENAI_KEY}}',
          next: ['n-2'],
        },
        order: 1,
      },
      {
        id: 'n-2',
        type: 'WEBHOOK',
        config: JSON.stringify({
          token: '{{TENANT_SECRET_SLACK_BOT}}',
          next: [],
        }),
        order: 2,
      },
    ];
    mockState.secretRows = [
      { key: 'TENANT_SECRET_OPENAI_KEY' },
      { key: 'TENANT_SECRET_SLACK_BOT' },
    ];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    expect(report.passed).toBe(true);
    expect(report.checks.secrets).toBe(true);
    expect(report.details.missingSecrets).toEqual([]);
    expect(Array.isArray(mockState.inArrayArg)).toBe(true);
    expect([...(mockState.inArrayArg as string[])].sort()).toEqual([
      'TENANT_SECRET_OPENAI_KEY',
      'TENANT_SECRET_SLACK_BOT',
    ]);
  });

  it('fails validation and reports missing secrets when vault keys are absent', async () => {
    mockState.nodeRows = [
      {
        id: 'n-1',
        type: 'AI_TRANSFORM',
        config: { auth: '{{TENANT_SECRET_API_TOKEN}}', next: [] },
        order: 1,
      },
    ];
    mockState.secretRows = [];

    const report = await ResilienceValidator.validate('wf-1', 'tenant-a');

    expect(report.passed).toBe(false);
    expect(report.checks.secrets).toBe(false);
    expect(report.details.missingSecrets).toEqual(['TENANT_SECRET_API_TOKEN']);
    expect(report.error).toContain('TENANT_SECRET_API_TOKEN');
  });

  it('allows up to 5 AI_TRANSFORM nodes and fails on 6', async () => {
    mockState.nodeRows = Array.from({ length: 5 }, (_, idx) => ({
      id: `ai-${idx + 1}`,
      type: 'AI_TRANSFORM',
      config: { next: idx < 4 ? [`ai-${idx + 2}`] : [] },
      order: idx + 1,
    }));

    const fivePass = await ResilienceValidator.validate('wf-1', 'tenant-a');
    expect(fivePass.passed).toBe(true);
    expect(fivePass.checks.limits).toBe(true);
    expect(fivePass.details.aiNodeCount).toBe(5);

    mockState.nodeRows = Array.from({ length: 6 }, (_, idx) => ({
      id: `ai-${idx + 1}`,
      type: 'AI_TRANSFORM',
      config: { next: idx < 5 ? [`ai-${idx + 2}`] : [] },
      order: idx + 1,
    }));

    const sixFail = await ResilienceValidator.validate('wf-1', 'tenant-a');
    expect(sixFail.passed).toBe(false);
    expect(sixFail.checks.limits).toBe(false);
    expect(sixFail.details.aiNodeCount).toBe(6);
    expect(sixFail.error).toContain('6 AI nodes');
  });
});
