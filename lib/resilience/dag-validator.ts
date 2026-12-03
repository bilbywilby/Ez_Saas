//HR lib/resilience/dag-validator.ts
// Deterministic graph analysis over preloaded nodes (single DB fetch upstream).

export interface DagNode {
  id: string;
  config: unknown; // JSON string or already-parsed object
}

export interface DagAnalysis {
  hasCycle: boolean;
  cyclePath?: string[];
  danglingRefs: string[]; // "nodeId->missingTargetId"
  malformedConfigs: string[]; // node IDs whose config failed to parse
}

export class DAGValidator {
  static analyze(preloadedNodes: DagNode[]): DagAnalysis {
    const graph = new Map<string, string[]>();
    const danglingRefs = new Set<string>();
    const malformedConfigs: string[] = [];
    const nodeIds = new Set<string>(preloadedNodes.map((n) => n.id));

    for (const node of preloadedNodes) {
      let targets: string[] = [];
      try {
        const config =
          typeof node.config === 'string' ? JSON.parse(node.config) : node.config;
        if (config === null || typeof config !== 'object' || Array.isArray(config)) {
          malformedConfigs.push(node.id);
          graph.set(node.id, []);
          continue;
        }
        const next = (config as { next?: unknown }).next;
        if (next !== undefined && !Array.isArray(next)) {
          malformedConfigs.push(node.id);
          graph.set(node.id, []);
          continue;
        }
        if (Array.isArray(next)) {
          targets = next.filter((t): t is string => typeof t === 'string');
        }
      } catch {
        malformedConfigs.push(node.id);
        graph.set(node.id, []);
        continue;
      }

      for (const target of targets) {
        if (!nodeIds.has(target)) {
          danglingRefs.add(`${node.id}->${target}`);
        }
      }
      graph.set(node.id, targets);
    }

    // 3-color DFS (WHITE=0, GRAY=1, BLACK=2) over preloaded nodes
    const WHITE = 0,
      GRAY = 1,
      BLACK = 2;
    const color = new Map<string, number>();
    preloadedNodes.forEach((n) => color.set(n.id, WHITE));

    let cycleFound = false;
    let path: string[] | undefined;

    const dfs = (nodeId: string, stack: string[]): boolean => {
      color.set(nodeId, GRAY);
      stack.push(nodeId);

      for (const neighbor of graph.get(nodeId) ?? []) {
        if (color.get(neighbor) === GRAY) {
          cycleFound = true;
          path = [...stack, neighbor];
          return true;
        }
        if (color.get(neighbor) === WHITE && dfs(neighbor, stack)) {
          return true;
        }
      }

      stack.pop();
      color.set(nodeId, BLACK);
      return false;
    };

    for (const node of preloadedNodes) {
      if (color.get(node.id) === WHITE && dfs(node.id, [])) {
        break;
      }
    }

    return {
      hasCycle: cycleFound,
      cyclePath: path,
      danglingRefs: [...danglingRefs],
      malformedConfigs,
    };
  }
}
