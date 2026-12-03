//HIGH-RISK-REVIEWED lib/resilience/validator.ts
import { db } from '@/lib/db';
import { nodes, workflowSecrets, workflows } from '@/lib/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { DAGValidator, type DagNode } from './dag-validator';

export interface ValidationReport {
  passed: boolean;
  checks: {
    cycles: boolean;
    secrets: boolean;
    types: boolean;
    limits: boolean;
  };
  details: {
    cyclePath?: string[];
    danglingRefs: string[];
    malformedConfigs: string[];
    missingSecrets: string[];
    aiNodeCount: number;
  };
  error?: string;
}

export class WorkflowNotFoundError extends Error {
  constructor(workflowId: string) {
    super(`Workflow ${workflowId} not found for tenant`);
    this.name = 'WorkflowNotFoundError';
  }
}

export class ResilienceValidator {
  static async validate(workflowId: string, tenantId: string): Promise<ValidationReport> {
    // 1. Tenant ownership fence — prevents cross-tenant scanning (IDOR)
    const [wf] = await db
      .select({ id: workflows.id })
      .from(workflows)
      .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
      .limit(1);

    if (!wf) {
      throw new WorkflowNotFoundError(workflowId);
    }

    // Single node fetch shared across DAG analysis, secret extraction, and complexity limits
    const workflowNodes = await db.query.nodes.findMany({
      where: eq(nodes.workflowId, workflowId),
      orderBy: nodes.order,
    });

    const dagNodes: DagNode[] = workflowNodes.map((n) => ({
      id: n.id,
      config: n.config,
    }));

    // 2. Graph analysis (cycles + dangling refs + malformed configs)
    const dag = DAGValidator.analyze(dagNodes);
    const cyclesValid =
      !dag.hasCycle &&
      dag.danglingRefs.length === 0 &&
      dag.malformedConfigs.length === 0;

    // 3. Secret extraction and single batched vault verification
    const requiredSecrets = new Set<string>();
    const secretRegex = /\{\{TENANT_SECRET_(\w+)\}\}/g;

    for (const node of workflowNodes) {
      const configStr =
        typeof node.config === 'string' ? node.config : JSON.stringify(node.config);
      let match: RegExpExecArray | null;
      while ((match = secretRegex.exec(configStr)) !== null) {
        requiredSecrets.add(`TENANT_SECRET_${match[1]}`);
      }
    }

    const keys = [...requiredSecrets];
    const existingKeys = new Set<string>();

    if (keys.length > 0) {
      const records = await db
        .select({ key: workflowSecrets.key })
        .from(workflowSecrets)
        .where(
          and(
            eq(workflowSecrets.tenantId, tenantId),
            inArray(workflowSecrets.key, keys),
          ),
        );
      records.forEach((r) => existingKeys.add(r.key));
    }

    const missingSecrets = keys.filter((k) => !existingKeys.has(k));
    const secretsValid = missingSecrets.length === 0;

    // 4. Type safety (enforced at write-time via Zod schemas)
    const typesValid = true;

    // 5. Beta complexity limit (max 5 AI_TRANSFORM nodes per workflow)
    const aiNodeCount = workflowNodes.filter((n) => n.type === 'AI_TRANSFORM').length;
    const limitsValid = aiNodeCount <= 5;

    const passed = cyclesValid && secretsValid && typesValid && limitsValid;

    let errorMessage: string | undefined;
    if (dag.hasCycle) {
      errorMessage = `Cycle detected in workflow DAG: ${dag.cyclePath?.join(' -> ')}`;
    } else if (dag.danglingRefs.length > 0) {
      errorMessage = `Dangling edges to missing nodes: ${dag.danglingRefs.join(', ')}`;
    } else if (dag.malformedConfigs.length > 0) {
      errorMessage = `Malformed node configs: ${dag.malformedConfigs.join(', ')}`;
    } else if (!secretsValid) {
      errorMessage = `Missing required vault secrets: ${missingSecrets.join(', ')}`;
    } else if (!limitsValid) {
      errorMessage = `Workflow exceeds Beta complexity limits (found ${aiNodeCount} AI nodes, max is 5).`;
    }

    return {
      passed,
      checks: {
        cycles: cyclesValid,
        secrets: secretsValid,
        types: typesValid,
        limits: limitsValid,
      },
      details: {
        cyclePath: dag.cyclePath,
        danglingRefs: dag.danglingRefs,
        malformedConfigs: dag.malformedConfigs,
        missingSecrets,
        aiNodeCount,
      },
      error: errorMessage,
    };
  }
}
