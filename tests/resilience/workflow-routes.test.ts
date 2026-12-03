import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  class MockWorkflowNotFoundError extends Error {
    constructor(workflowId: string) {
      super(`Workflow ${workflowId} not found for tenant`);
      this.name = 'WorkflowNotFoundError';
    }
  }

  return {
    MockWorkflowNotFoundError,
    session: null as { user?: { tenantId?: string } } | null,
    validateResult: {
      passed: true,
      checks: { cycles: true, secrets: true, types: true, limits: true },
      details: {
        cyclePath: undefined as string[] | undefined,
        danglingRefs: [] as string[],
        malformedConfigs: [] as string[],
        missingSecrets: [] as string[],
        aiNodeCount: 0,
      },
      error: undefined as string | undefined,
    },
    validateShouldThrowNotFound: false,
    updateQueue: [] as Array<Array<Record<string, unknown>>>,
    updateCalls: [] as Array<{ setArg: unknown; whereArg: unknown }>,
    ltCalls: [] as Array<{ col: unknown; val: unknown }>,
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
      headers: new Map<string, string>(),
      json: async () => body,
    }),
  },
}));

vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => mockState.session),
}));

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
    validate: vi.fn(async (workflowId: string, _tenantId: string) => {
      if (mockState.validateShouldThrowNotFound) {
        throw new mockState.MockWorkflowNotFoundError(workflowId);
      }
      return mockState.validateResult;
    }),
  },
}));

import { GET as scanGet } from '@/app/api/workflows/[id]/scan/route';
import { POST as activatePost } from '@/app/api/workflows/[id]/activate/route';
import { POST as resetPost } from '@/app/api/workflows/[id]/reset/route';

const makeReq = (path: string) => new Request(`http://localhost${path}`) as never;
const makeParams = (id: string) => ({ params: Promise.resolve({ id }) });

describe('Workflow resilience routes (/scan, /activate, /reset)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.session = { user: { tenantId: 'tenant-1' } };
    mockState.validateShouldThrowNotFound = false;
    mockState.validateResult = {
      passed: true,
      checks: { cycles: true, secrets: true, types: true, limits: true },
      details: {
        cyclePath: undefined,
        danglingRefs: [],
        malformedConfigs: [],
        missingSecrets: [],
        aiNodeCount: 1,
      },
      error: undefined,
    };
    mockState.updateQueue = [];
    mockState.updateCalls = [];
    mockState.ltCalls = [];
  });

  describe('GET /api/workflows/[id]/scan', () => {
    it('returns 401 when session or tenantId is missing', async () => {
      mockState.session = null;
      const res = await scanGet(makeReq('/api/workflows/wf-1/scan'), makeParams('wf-1'));
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
    });

    it('returns 404 on missing or cross-tenant workflow', async () => {
      mockState.validateShouldThrowNotFound = true;
      const res = await scanGet(
        makeReq('/api/workflows/wf-foreign/scan'),
        makeParams('wf-foreign'),
      );
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: 'Workflow not found' });
    });

    it('returns 200 with validation report and timestamp for authorized tenant', async () => {
      const res = await scanGet(makeReq('/api/workflows/wf-1/scan'), makeParams('wf-1'));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.workflowId).toBe('wf-1');
      expect(body.passed).toBe(true);
      expect(typeof body.scannedAt).toBe('string');
    });
  });

  describe('POST /api/workflows/[id]/activate', () => {
    it('returns 401 when unauthenticated', async () => {
      mockState.session = null;
      const res = await activatePost(
        makeReq('/api/workflows/wf-1/activate'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(401);
    });

    it('returns 409 when workflow is not in draft state and has no stale activating lock', async () => {
      mockState.updateQueue = [[]];
      const res = await activatePost(
        makeReq('/api/workflows/wf-1/activate'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(409);
    });

    it('reclaims a stale activating lock (older than 5 minutes) and activates workflow', async () => {
      const beforeMs = Date.now();
      mockState.updateQueue = [
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'activating' }],
        [{ id: 'wf-1', tenantId: 'tenant-1', status: 'active' }],
      ];

      const res = await activatePost(
        makeReq('/api/workflows/wf-1/activate'),
        makeParams('wf-1'),
      );
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body).toEqual({ success: true, status: 'active' });
      expect(mockState.ltCalls.length).toBeGreaterThanOrEqual(1);
      const cutoff = mockState.ltCalls[0]?.val as Date;
      expect(cutoff).toBeInstanceOf(Date);
      const expectedCutoff = beforeMs - 5 * 60 * 1000;
      expect(Math.abs(cutoff.getTime() - expectedCutoff)).toBeLessThan(2000);
    });

    it('transitions to failed_activation and returns 400 when validation fails', async () => {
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

      const res = await activatePost(
        makeReq('/api/workflows/wf-1/activate'),
        makeParams('wf-1'),
      );
      const body = await res.json();
      expect(res.status).toBe(400);
      expect(body.error).toBe('Resilience Protocol Failed');
      expect(mockState.updateCalls[1]?.setArg).toMatchObject({ status: 'failed_activation' });
    });

    it('returns 404 if validator throws WorkflowNotFoundError after lock acquisition', async () => {
      mockState.validateShouldThrowNotFound = true;
      mockState.updateQueue = [[{ id: 'wf-1', tenantId: 'tenant-1', status: 'activating' }]];
      const res = await activatePost(
        makeReq('/api/workflows/wf-1/activate'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: 'Workflow not found' });
    });
  });

  describe('POST /api/workflows/[id]/reset', () => {
    it('returns 401 when unauthenticated', async () => {
      mockState.session = null;
      const res = await resetPost(
        makeReq('/api/workflows/wf-1/reset'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(401);
    });

    it('returns 409 when workflow is not in a resettable state', async () => {
      mockState.updateQueue = [[]];
      const res = await resetPost(
        makeReq('/api/workflows/wf-1/reset'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(409);
    });

    it('resets a failed_activation workflow back to draft', async () => {
      mockState.updateQueue = [[{ id: 'wf-1', tenantId: 'tenant-1', status: 'draft' }]];
      const res = await resetPost(
        makeReq('/api/workflows/wf-1/reset'),
        makeParams('wf-1'),
      );
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body).toEqual({ success: true, status: 'draft' });
      expect(mockState.updateCalls[0]?.setArg).toMatchObject({ status: 'draft' });
    });

    it('allows reclaiming a stale activating lock back to draft', async () => {
      mockState.updateQueue = [[{ id: 'wf-1', tenantId: 'tenant-1', status: 'draft' }]];
      const res = await resetPost(
        makeReq('/api/workflows/wf-1/reset'),
        makeParams('wf-1'),
      );
      expect(res.status).toBe(200);
      expect(mockState.ltCalls.length).toBeGreaterThanOrEqual(1);
    });
  });
});
