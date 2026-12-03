#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const opts = {
    mode: 'match',
    pattern: undefined,
    delimiter: '.',
    maxRetries: 3,
    blockedTags: [],
    inputFile: null,
    format: 'json',
  };

  let i = 0;
  if (argv[0] === 'match' || argv[0] === 'retryable') {
    opts.mode = argv[0];
    i = 1;
  }

  while (i < argv.length) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--mode' && next) {
      opts.mode = next;
      i += 2;
    } else if (arg === '--pattern' && next) {
      opts.pattern = next;
      i += 2;
    } else if (arg === '--delimiter' && next) {
      opts.delimiter = next;
      i += 2;
    } else if (arg === '--max-retries' && next) {
      const parsed = Number.parseInt(next, 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`Invalid --max-retries value: ${next}`);
      }
      opts.maxRetries = parsed;
      i += 2;
    } else if (arg === '--blocked-tags' && next) {
      opts.blockedTags = next
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      i += 2;
    } else if (arg === '--input' && next) {
      opts.inputFile = next;
      i += 2;
    } else if (arg === '--format' && next) {
      if (next !== 'json' && next !== 'tsv') {
        throw new Error(`Unsupported --format value: ${next}`);
      }
      opts.format = next;
      i += 2;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  if (!opts.pattern) {
    opts.pattern = opts.mode === 'retryable' ? '**@failed' : '**';
  }

  return opts;
}

function readNodesInput(inputFile) {
  const raw = inputFile
    ? fs.readFileSync(inputFile, 'utf8')
    : fs.readFileSync(0, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const parsed = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected top-level JSON array of DAG nodes');
  }
  return parsed;
}

async function loadEngineModules(repoRoot) {
  const distWildcards = path.join(repoRoot, 'dist/lib/omega-wildcards.js');
  const distRecovery = path.join(repoRoot, 'dist/lib/dag-recovery.js');
  if (fs.existsSync(distWildcards) && fs.existsSync(distRecovery)) {
    const [wildcardsMod, recoveryMod] = await Promise.all([
      import(pathToFileURL(distWildcards).href),
      import(pathToFileURL(distRecovery).href),
    ]);
    return { wildcardsMod, recoveryMod };
  }

  const srcWildcards = path.join(repoRoot, 'src/lib/omega-wildcards.ts');
  const srcRecovery = path.join(repoRoot, 'src/lib/dag-recovery.ts');
  const [wildcardsMod, recoveryMod] = await Promise.all([
    import(pathToFileURL(srcWildcards).href),
    import(pathToFileURL(srcRecovery).href),
  ]);
  return { wildcardsMod, recoveryMod };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const nodes = readNodesInput(opts.inputFile);
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const { wildcardsMod, recoveryMod } = await loadEngineModules(repoRoot);

  if (opts.mode === 'match') {
    const matched = wildcardsMod.selectMatchingNodes(nodes, {
      pattern: opts.pattern,
      delimiter: opts.delimiter,
    });
    if (opts.format === 'tsv') {
      for (const n of matched) {
        process.stdout.write(`${n.id}\t${n.state ?? ''}\t${n.type ?? ''}\n`);
      }
    } else {
      process.stdout.write(`${JSON.stringify(matched, null, 2)}\n`);
    }
    return;
  }

  if (opts.mode === 'retryable') {
    const candidates = recoveryMod.collectRetryableFailedNodes(nodes, {
      pattern: opts.pattern,
      delimiter: opts.delimiter,
      policy: {
        maxRetries: opts.maxRetries,
        blockedTags: opts.blockedTags,
      },
    });
    if (opts.format === 'tsv') {
      for (const c of candidates) {
        process.stdout.write(
          `${c.node.id}\t${c.node.state ?? ''}\t${c.retryCount}/${c.maxRetries}\n`,
        );
      }
    } else {
      process.stdout.write(`${JSON.stringify(candidates, null, 2)}\n`);
    }
    return;
  }

  throw new Error(`Unsupported mode: ${opts.mode}`);
}

main().catch((err) => {
  process.stderr.write(`omega-query error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
