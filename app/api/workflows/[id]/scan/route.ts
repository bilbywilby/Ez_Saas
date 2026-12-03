//HIGH-RISK-REVIEWED app/api/workflows/[id]/scan/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { ResilienceValidator, WorkflowNotFoundError } from '@/lib/resilience/validator';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth();
    if (!session?.user?.tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const report = await ResilienceValidator.validate(id, session.user.tenantId);

    return NextResponse.json({
      workflowId: id,
      scannedAt: new Date().toISOString(),
      ...report,
    });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      return NextResponse.json({ error: 'Workflow not found' }, { status: 404 });
    }
    console.error('Workflow scan failed:', error);
    return NextResponse.json(
      { error: 'Internal Server Error during workflow scan' },
      { status: 500 },
    );
  }
}
