//HIGH-RISK-REVIEWED app/api/workflows/[id]/reset/route.ts
// Un-bricks a workflow: failed_activation (or stale activating) -> draft.
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { workflows } from '@/lib/schema';
import { and, eq, lt, or } from 'drizzle-orm';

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

    const [reset] = await db
      .update(workflows)
      .set({ status: 'draft', updatedAt: new Date() })
      .where(
        and(
          eq(workflows.id, workflowId),
          eq(workflows.tenantId, session.user.tenantId),
          or(
            eq(workflows.status, 'failed_activation'),
            and(
              eq(workflows.status, 'activating'),
              lt(workflows.updatedAt, new Date(Date.now() - STALE_ACTIVATION_MS)),
            ),
          ),
        ),
      )
      .returning();

    if (!reset) {
      return NextResponse.json(
        { error: 'Workflow not in a resettable state (failed_activation or stale activating).' },
        { status: 409 },
      );
    }

    return NextResponse.json({ success: true, status: 'draft' });
  } catch (error) {
    console.error('Workflow reset failed:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
