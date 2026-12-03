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
    suspectTokens: string[];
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

// Any {{...}} placeholder, canonical or not — used for near-miss detection.
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;
// The exact supported grammar: word characters only after the underscore.
const CANONICAL_SECRET_RE = /^TENANT_SECRET_\w+$/;

export class ResilienceValidator {
  static async validate(workflowId: string, tenantId: string): Promise<ValidationReport> {
    // Tenant ownership fence — prevents cross-tenant scanning (IDOR).
    const [wf] = await db
      .select({ id: workflows.id })
      .from(workflows)
      .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
      .limit(1);
    if (!wf) throw new WorkflowNotFoundError(workflowId);

    const workflowNodes = await db.query.nodes.findMany({
      where: eq(nodes.workflowId, workflowId),
      orderBy: nodes.order,
    });
    const dagNodes: DagNode[] = workflowNodes.map((n) => ({
      id: n.id,
      config: n.config,
    }));

    // 1. Graph analysis (cycles + dangling refs + malformed configs)
    const dag = DAGValidator.analyze(dagNodes);
    const cyclesValid =
      !dag.hasCycle &&
      dag.danglingRefs.length === 0 &&
      dag.malformedConfigs.length === 0;

    // 2. Secret extraction and batched vault verification (one round-trip).
    //    Near-miss placeholders (wrong case, hyphens, spaces) fail closed:
    //    a typo'd token must never pass validation only to break at runtime.
    const requiredSecrets = new Set<string>();
    const suspectTokens = new Set<string>();
    for (const node of workflowNodes) {
      const configStr =
        typeof node.config === 'string' ? node.config : JSON.stringify(node.config);
      let match;
      while ((match = PLACEHOLDER_RE.exec(configStr)) !== null) {
        const inner = match[1].trim();
        if (inner === '') continue; // '{{}}' — empty braces carry no intent
        if (CANONICAL_SECRET_RE.test(inner)) {
          requiredSecrets.add(inner);
          continue;
        }
        if (inner.toUpperCase().startsWith('TENANT_SECRET')) {
          suspectTokens.add(inner);
        }
      }
    }

    const keys = [...requiredSecrets];
    const existingKeys = new Set<string>();
    if (keys.length > 0) {
      const records = await db
        .select({ key: workflowSecrets.key })
        .from(workflowSecrets)
        .where(
          and(eq(workflowSecrets.tenantId, tenantId), inArray(workflowSecrets.key, keys)),
        );
      records.forEach((r) => existingKeys.add(r.key));
    }
    const missingSecrets = keys.filter((k) => !existingKeys.has(k));
    const secretsValid = missingSecrets.length === 0 && suspectTokens.size === 0;

    // 3. Type safety: enforced by Zod at node-config write-time; nothing to check here.
    const typesValid = true;

    // 4. Beta complexity limit (max 5 AI nodes per workflow)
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
    } else if (suspectTokens.size > 0) {
      errorMessage =
        `Non-canonical secret token(s): ${[...suspectTokens].join(', ')} — ` +
        `use exact form {{TENANT_SECRET_NAME}} (letters, digits, underscores only)`;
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
        suspectTokens: [...suspectTokens],
        aiNodeCount,
      },
      error: errorMessage,
    };
  }
}
