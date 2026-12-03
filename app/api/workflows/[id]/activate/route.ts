//HIGH-RISK-REVIEWED app/api/workflows/[id]/activate/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { workflows } from '@/lib/schema';
import { and, eq, lt, or } from 'drizzle-orm';
import { ResilienceValidator, WorkflowNotFoundError } from '@/lib/resilience/validator';

const STALE_ACTIVATION_MS = 5 * 60 * 1000;

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth();
    if (!session?.user?.tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id: workflowId } = await params;
    const tenantId = session.user.tenantId;

    // 1. Atomic state lock: draft (or stale activating > 5m) -> activating
    const [locked] = await db
      .update(workflows)
      .set({ status: 'activating', updatedAt: new Date() })
      .where(
        and(
          eq(workflows.id, workflowId),
          eq(workflows.tenantId, tenantId),
          or(
            eq(workflows.status, 'draft'),
            and(
              eq(workflows.status, 'activating'),
              lt(workflows.updatedAt, new Date(Date.now() - STALE_ACTIVATION_MS)),
            ),
          ),
        ),
      )
      .returning();

    if (!locked) {
      return NextResponse.json(
        { error: 'Workflow not in draft state or already activating/active.' },
        { status: 409 },
      );
    }

    // 2. Resilience validation pass
    let validation;
    try {
      validation = await ResilienceValidator.validate(workflowId, tenantId);
    } catch (e) {
      if (e instanceof WorkflowNotFoundError) {
        return NextResponse.json({ error: 'Workflow not found' }, { status: 404 });
      }
      throw e;
    }

    if (!validation.passed) {
      await db
        .update(workflows)
        .set({ status: 'failed_activation', updatedAt: new Date() })
        .where(
          and(
            eq(workflows.id, workflowId),
            eq(workflows.tenantId, tenantId),
            eq(workflows.status, 'activating'),
          ),
        );

      return NextResponse.json(
        { error: 'Resilience Protocol Failed', details: validation },
        { status: 400 },
      );
    }

    // 3. Tenant- and state-fenced finalization -> active
    const [activated] = await db
      .update(workflows)
      .set({ status: 'active', updatedAt: new Date() })
      .where(
        and(
          eq(workflows.id, workflowId),
          eq(workflows.tenantId, tenantId),
          eq(workflows.status, 'activating'),
        ),
      )
      .returning();

    if (!activated) {
      return NextResponse.json(
        { error: 'Activation lock lost prior to finalization.' },
        { status: 409 },
      );
    }

    return NextResponse.json({ success: true, status: 'active' });
  } catch (error) {
    console.error('Activation failed:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
