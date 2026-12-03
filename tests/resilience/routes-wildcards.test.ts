//HR tests/resilience/routes-wildcards.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  class MockWorkflowNotFoundError extends Error {
    constructor(workflowId: string) {
      super(`Workflow ${workflowId} not found for tenant`);
      this.name = 'WorkflowNotFoundError';
    }
  }
  return {
    session: null as { user?: { tenantId?: string } } | null,
  validateCalls: 0,
  validateResult: {
    passed: true,
    checks: { cycles: true, secrets: true, types: true, limits: true },
    details: {
      cyclePath: undefined as string[] | undefined,
      danglingRefs: [] as string[],
      malformedConfigs: [] as string[],
      missingSecrets: [] as string[],
      suspectTokens: [] as string[],
      aiNodeCount: 1,
    },
    error: undefined as string | undefined,
  },
  updateQueue: [] as Array<Array<Record<string, unknown>>>,
  updateCalls: [] as Array<{ setArg: unknown; whereArg: unknown }>,
    ltCalls: [] as Array<{ col: unknown; val: unknown }>,
    MockWorkflowNotFoundError,
  };
});

vi.mock('next/server', () => ({
  NextRequest: class MockNextRequest {
    url: string;
    constructor(url: string) {
      this.url = url;
    }
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => mockState.session),
}));

// NOTE: 'lte' is deliberately NOT exported. If any route regresses from
// lt() to lte(), the import is undefined and the suite crashes loudly.
vi.mock('drizzle-orm', () => ({
  and: vi.fn((...conditions: unknown[]) => ({ op: 'and', conditions })),
  eq: vi.fn((col: unknown, val: unknown) => ({ op: 'eq', col, val })),
  lt: vi.fn((col: unknown, val: unknown) => {
    mockState.ltCalls.push({ col, val });
    return { op: 'lt', col, val };
  }),
  or: vi.fn((...conditions: unknown[]) => ({ op: 'or', conditions })),
}));

vi.mock('@/lib/schema', () => ({
  workflows: {
    __table: 'workflows',
    id: 'workflows.id',
    tenantId: 'workflows.tenantId',
    status: 'workflows.status',
    updatedAt: 'workflows.updatedAt',
  },
}));

vi.mock('@/lib/db', () => ({
  db: {
    update: vi.fn(() => ({
      set: vi.fn((setArg: unknown) => ({
        where: vi.fn((whereArg: unknown) => {
          mockState.updateCalls.push({ setArg, whereArg });
          const nextRows = mockState.updateQueue.shift() ?? [];
          return { returning: vi.fn(async () => nextRows) };
        }),
      })),
    })),
  },
}));


vi.mock('@/lib/resilience/validator', () => ({
  WorkflowNotFoundError: mockState.MockWorkflowNotFoundError,
  ResilienceValidator: {
    validate: vi.fn(async () => {
      mockState.validateCalls += 1;
      return mockState.validateResult;
    }),
  },
}));

import { GET as scanGet } from '../../app/api/workflows/[id]/scan/route';
import { POST as activatePost } from '../../app/api/workflows/[id]/activate/route';
import { POST as resetPost } from '../../app/api/workflows/[id]/reset/route';

const makeReq = (path: string) => new Request(`http://localhost${path}`) as never;
const makeParams = (id: string) => ({ params: Promise.resolve({ id }) });

const FIVE_MIN_MS = 5 * 60 * 1000;

describe('Route wildcards: stale-lock clock, races, session shapes, rollback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.session = { user: { tenantId: 'tenant-1' } };
    mockState.validateCalls = 0;
    mockState.validateResult = {
      passed: true,
      checks: { cycles: true, secrets: true, types: true, limits: true },
      details: {
        cyclePath: undefined,
        danglingRefs: [],
        malformedConfigs: [],
        missingSecrets: [],
        suspectTokens: [],
        aiNodeCount: 1,
      },
      error: undefined,
    };
    mockState.updateQueue = [];
    mockState.updateCalls = [];
    mockState.ltCalls = [];
  });

  describe('stale-lock cutoff precision (wildcard 7)', () => {
    it('activate computes the cutoff at exactly now - 5 minutes (no off-by-one drift)', async () => {
      mockState.updateQueue = [
        [{ id: 'wf-1', status: 'activating' }],
        [{ id: 'wf-1', status: 'active' }],
      ];
      const before = Date.now();
      const res = await activatePost(makeReq('/x'), makeParams('wf-1'));
      const after = Date.now();

      expect(res.status).toBe(200);
      expect(mockState.ltCalls.length).toBeGreaterThanOrEqual(1);
      const cutoff = mockState.ltCalls[0].val as Date;
      expect(cutoff).toBeInstanceOf(Date);
      expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - FIVE_MIN_MS);
      expect(cutoff.getTime()).toBeLessThanOrEqual(after - FIVE_MIN_MS);
    });

    it('reset uses the identical 5-minute cutoff constant', async () => {
      mockState.updateQueue = [[{ id: 'wf-1', status: 'draft' }]];
      const before = Date.now();
      const res = await resetPost(makeReq('/x'), makeParams('wf-1'));
      const after = Date.now();

      expect(res.status).toBe(200);
      const cutoff = mockState.ltCalls[0].val as Date;
      expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - FIVE_MIN_MS);
      expect(cutoff.getTime()).toBeLessThanOrEqual(after - FIVE_MIN_MS);
    });
  });

  describe('concurrent activation race (wildcard 8)', () => {
    it('exactly one caller acquires the lock; the loser gets a deterministic 409 without re-scanning', async () => {
      mockState.updateQueue = [
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'activating' }],
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'active' }],
      ];
      const first = await activatePost(makeReq('/x'), makeParams('wf-1'));
      expect(first.status).toBe(200);
      expect(mockState.validateCalls).toBe(1);

      mockState.updateQueue = [[]];
      const second = await activatePost(makeReq('/x'), makeParams('wf-1'));

      expect(second.status).toBe(409);
      expect(mockState.validateCalls).toBe(1);
      expect(mockState.updateCalls.length).toBe(3);
    });
  });

  describe('malformed sessions fail closed (wildcard 9)', () => {
    const shapes: unknown[] = [
      {},
      { user: {} },
      { user: { tenantId: '' } },
      { user: { tenantId: null } },
    ];

    it.each(shapes)('returns 401 with zero DB writes for session %j on all three routes', async (shape) => {
      mockState.session = shape as never;
      mockState.updateQueue = [];
      mockState.updateCalls = [];
      mockState.validateCalls = 0;

      const scan = await scanGet(makeReq('/x'), makeParams('wf-1'));
      const activate = await activatePost(makeReq('/x'), makeParams('wf-1'));
      const reset = await resetPost(makeReq('/x'), makeParams('wf-1'));

      for (const res of [scan, activate, reset]) {
        expect(res.status).toBe(401);
      }
      expect(mockState.updateCalls.length).toBe(0);
      expect(mockState.validateCalls).toBe(0);
    });
  });

  describe('post-failure state rollback (wildcard 10)', () => {
    it('activation failure lands in failed_activation, never stuck in activating, and /reset recovers to draft', async () => {
      mockState.validateResult = {
        ...mockState.validateResult,
        passed: false,
        checks: { cycles: false, secrets: true, types: true, limits: true },
        details: {
          ...mockState.validateResult.details,
          cyclePath: ['n1', 'n2', 'n1'],
        },
        error: 'Cycle detected in workflow DAG: n1 -> n2 -> n1',
      };
      mockState.updateQueue = [
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'activating' }],
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'failed_activation' }],
      ];

      const failedActivate = await activatePost(makeReq('/x'), makeParams('wf-1'));
      const failedBody = await failedActivate.json();
      expect(failedActivate.status).toBe(400);
      expect(failedBody.error).toBe('Resilience Protocol Failed');
      expect(mockState.updateCalls[1]?.setArg).toMatchObject({ status: 'failed_activation' });

      mockState.updateQueue = [[{ id: 'wf-1', tenantId: 'tenant-1', status: 'draft' }]];
      const recoveredReset = await resetPost(makeReq('/x'), makeParams('wf-1'));
      const resetBody = await recoveredReset.json();
      expect(recoveredReset.status).toBe(200);
      expect(resetBody).toEqual({ success: true, status: 'draft' });
      expect(mockState.updateCalls[2]?.setArg).toMatchObject({ status: 'draft' });
    });
  });
});
