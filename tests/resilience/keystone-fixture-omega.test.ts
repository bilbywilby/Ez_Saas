import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../..');
const QUERY_SCRIPT = path.join(REPO_ROOT, 'scripts/omega-query.mjs');
const TSX_BIN = path.join(REPO_ROOT, 'node_modules/.bin/tsx');

interface FixtureNode {
  id: string;
  state?: string;
  type?: string;
  retries?: number;
}

function runOmegaQuery(args: string[], inputFile: string): string {
  const runner = fs.existsSync(TSX_BIN) ? TSX_BIN : 'npx';
  const runnerArgs = fs.existsSync(TSX_BIN)
    ? [QUERY_SCRIPT, ...args, '--input', inputFile]
    : ['--yes', 'tsx', QUERY_SCRIPT, ...args, '--input', inputFile];

  return execFileSync(runner, runnerArgs, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

describe('deterministic keystone fixture and omega-query CLI counts', () => {
  it('validates top-level array schema and match/retryable counts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-fixture-'));
    const fixturePath = path.join(tmpDir, 'keystone_nodes_fixture.json');

    try {
      const fixtureNodes: FixtureNode[] = [
        {
          id: 'keystone.FOLD_MANIFEST.files.0.path',
          state: 'ready',
          type: 'field',
          retries: 0,
        },
        {
          id: 'keystone.HANDOVER.repository',
          state: 'ready',
          type: 'field',
          retries: 0,
        },
        {
          id: 'keystone.fixture.failed_probe',
          state: 'failed',
          type: 'probe',
          retries: 0,
        },
        {
          id: 'other.workspace.node',
          state: 'failed',
          type: 'probe',
          retries: 0,
        },
      ];

      fs.writeFileSync(fixturePath, `${JSON.stringify(fixtureNodes, null, 2)}\n`, 'utf8');

      const parsed = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed.length).toBe(4);
      for (const node of parsed as FixtureNode[]) {
        expect(typeof node.id).toBe('string');
        expect(node.id.length).toBeGreaterThan(0);
      }

      const matchRaw = runOmegaQuery(
        ['--mode', 'match', '--pattern', 'keystone.**', '--delimiter', '.', '--format', 'tsv'],
        fixturePath,
      );
      const matchLines = matchRaw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      expect(matchLines).toHaveLength(3);

      const retryableRaw = runOmegaQuery(
        ['--mode', 'retryable', '--pattern', 'keystone.**@failed', '--delimiter', '.', '--format', 'tsv'],
        fixturePath,
      );
      const retryableLines = retryableRaw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      expect(retryableLines).toHaveLength(1);
      expect(retryableLines[0]).toContain('keystone.fixture.failed_probe');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
