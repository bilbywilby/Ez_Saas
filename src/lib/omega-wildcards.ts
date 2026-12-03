export type NodeState = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface DagNodeDescriptor {
  id: string;
  path?: string;
  type?: string;
  weight?: number;
  tags?: readonly string[];
  state?: NodeState;
  metadata?: Record<string, unknown>;
}

export type NodePredicate<TContext = Record<string, unknown>> = (
  node: DagNodeDescriptor,
  context: TContext,
) => boolean;

export interface RouteMatchResult {
  matched: boolean;
  params: Record<string, string>;
}

export interface CompiledBranchPattern {
  source: string;
  delimiter: string;
  requiredType?: string;
  requiredState?: NodeState;
  regex: RegExp;
}

export interface OmegaMatchOptions<TContext = Record<string, unknown>> {
  pattern: string;
  delimiter?: string;
  predicate?: NodePredicate<TContext>;
  context?: TContext;
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compileNamedPattern(
  pattern: string,
  delimiter = '/',
): { regex: RegExp; paramNames: string[] } {
  const escapedDelim = escapeRegexLiteral(delimiter);
  const paramNames: string[] = [];
  const tokenRegex = /:([a-zA-Z_][a-zA-Z0-9_]*)/g;

  let regexBody = '^';
  let lastIndex = 0;

  for (const match of pattern.matchAll(tokenRegex)) {
    const fullMatch = match[0];
    const paramName = match[1];
    const matchIndex = match.index ?? 0;

    regexBody += escapeRegexLiteral(pattern.slice(lastIndex, matchIndex));
    paramNames.push(paramName);
    regexBody += `(?<${paramName}>[^${escapedDelim}]+)`;
    lastIndex = matchIndex + fullMatch.length;
  }

  regexBody += escapeRegexLiteral(pattern.slice(lastIndex));
  regexBody += '$';

  return {
    regex: new RegExp(regexBody),
    paramNames,
  };
}

export function matchNamedRoute(
  pattern: string,
  target: string,
  delimiter = '/',
): RouteMatchResult {
  const { regex } = compileNamedPattern(pattern, delimiter);
  const match = regex.exec(target);

  if (!match) {
    return { matched: false, params: {} };
  }

  const params: Record<string, string> = {};
  if (match.groups) {
    for (const [key, val] of Object.entries(match.groups)) {
      if (val !== undefined) {
        params[key] = val;
      }
    }
  }

  return { matched: true, params };
}

export function splitConstraints(rawPattern: string): {
  pathPattern: string;
  requiredType?: string;
  requiredState?: NodeState;
} {
  let current = rawPattern;
  let requiredState: NodeState | undefined;
  let requiredType: string | undefined;

  const stateMatch = /^(.+?)\.?@([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(current);
  if (stateMatch) {
    current = stateMatch[1];
    requiredState = stateMatch[2] as NodeState;
  }

  const typeMatch = /^(.*?)<([a-zA-Z0-9_:-]+)>$/.exec(current);
  if (typeMatch) {
    current = typeMatch[1];
    requiredType = typeMatch[2];
  }

  return {
    pathPattern: current,
    requiredType,
    requiredState,
  };
}

export function compileBranchPattern(
  rawPattern: string,
  delimiter = '.',
): CompiledBranchPattern {
  const { pathPattern, requiredType, requiredState } = splitConstraints(rawPattern);
  const d = escapeRegexLiteral(delimiter);
  const segmentChar = `[^${d}]`;

  let body = '^';
  let i = 0;

  while (i < pathPattern.length) {
    // 1. Recursive Globbing (** / .** / **.)
    if (pathPattern.startsWith(`${delimiter}**`, i)) {
      body += `(?:${d}${segmentChar}+)*`;
      i += delimiter.length + 2;
      continue;
    }
    if (pathPattern.startsWith(`**${delimiter}`, i)) {
      body += `(?:${segmentChar}+${d})*`;
      i += 2 + delimiter.length;
      continue;
    }
    if (pathPattern.startsWith('**', i)) {
      body += '.*';
      i += 2;
      continue;
    }

    // 2. Negated Segment Matching !(a|b)
    if (pathPattern.startsWith('!(', i)) {
      let bracketCount = 1;
      let j = i + 2;
      while (j < pathPattern.length && bracketCount > 0) {
        if (pathPattern[j] === '(') bracketCount += 1;
        if (pathPattern[j] === ')') bracketCount -= 1;
        j += 1;
      }
      const inner = pathPattern.slice(i + 2, j - 1);
      const escapedAlts = inner
        .split('|')
        .map((alt) => alt.trim())
        .filter((alt) => alt.length > 0)
        .map(escapeRegexLiteral)
        .join('|');
      if (escapedAlts.length > 0) {
        body += `(?!(?:${escapedAlts})(?:${d}|$))${segmentChar}+`;
      } else {
        body += `${segmentChar}+`;
      }
      i = j;
      continue;
    }

    // 3. Brace Expansion {a,b,c}
    if (pathPattern[i] === '{') {
      let bracketCount = 1;
      let j = i + 1;
      while (j < pathPattern.length && bracketCount > 0) {
        if (pathPattern[j] === '{') bracketCount += 1;
        if (pathPattern[j] === '}') bracketCount -= 1;
        j += 1;
      }
      const options = pathPattern.slice(i + 1, j - 1).split(',');
      const escapedOptions = options.map((opt) => escapeRegexLiteral(opt)).join('|');
      body += `(?:${escapedOptions})`;
      i = j;
      continue;
    }

    // 4. Single Segment Wildcard (*)
    if (pathPattern[i] === '*') {
      body += `${segmentChar}*`;
      i += 1;
      continue;
    }

    body += escapeRegexLiteral(pathPattern[i]);
    i += 1;
  }

  body += '$';

  return {
    source: rawPattern,
    delimiter,
    requiredType,
    requiredState,
    regex: new RegExp(body),
  };
}

export function matchNodePattern<TContext = Record<string, unknown>>(
  node: DagNodeDescriptor,
  options: OmegaMatchOptions<TContext>,
): boolean {
  const delimiter = options.delimiter ?? '.';
  const compiled = compileBranchPattern(options.pattern, delimiter);
  const candidateValue = node.path ?? node.id;

  if (!compiled.regex.test(candidateValue)) {
    return false;
  }

  if (compiled.requiredType !== undefined && node.type !== compiled.requiredType) {
    return false;
  }

  if (compiled.requiredState !== undefined && node.state !== compiled.requiredState) {
    return false;
  }

  if (options.predicate) {
    return options.predicate(node, (options.context ?? {}) as TContext);
  }

  return true;
}

export function selectMatchingNodes<TContext = Record<string, unknown>>(
  nodes: readonly DagNodeDescriptor[],
  options: OmegaMatchOptions<TContext>,
): DagNodeDescriptor[] {
  return nodes.filter((node) => matchNodePattern(node, options));
}
