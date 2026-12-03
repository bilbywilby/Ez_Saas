import { describe, expect, it } from 'vitest';
import { type DagNodeDescriptor, selectMatchingNodes } from '../../src/lib/omega-wildcards';

describe('Omega Wildcards — Set Logic (Braces & Negation)', () => {
  const sampleNodes: DagNodeDescriptor[] = [
    { id: 'api.v1.user', type: 'endpoint' },
    { id: 'api.v2.user', type: 'endpoint' },
    { id: 'api.v3.user', type: 'endpoint' },
    { id: 'sync.audit.log', type: 'logger' },
    { id: 'sync.crm.push', type: 'connector' },
    { id: 'sync.crm.pull', type: 'connector' },
    { id: 'sync.metrics.cpu', type: 'logger' },
  ];

  it('matches multiple specific versions via brace expansion {v1,v2}', () => {
    const matched = selectMatchingNodes(sampleNodes, {
      pattern: 'api.{v1,v2}.user',
      delimiter: '.',
    });

    expect(matched.map((n) => n.id)).toEqual(['api.v1.user', 'api.v2.user']);
    expect(matched.map((n) => n.id)).not.toContain('api.v3.user');
  });

  it('excludes specific branches using negated set matching !(pattern)', () => {
    const matched = selectMatchingNodes(sampleNodes, {
      pattern: 'sync.!(audit).*',
      delimiter: '.',
    });

    expect(matched.map((n) => n.id)).toEqual([
      'sync.crm.push',
      'sync.crm.pull',
      'sync.metrics.cpu',
    ]);
    expect(matched.map((n) => n.id)).not.toContain('sync.audit.log');
  });

  it('handles complex combinations: braces and negation together', () => {
    const mixedNodes: DagNodeDescriptor[] = [
      { id: 'api.v1.user' },
      { id: 'api.v1.settings' },
      { id: 'api.v2.user' },
      { id: 'api.v2.profile' },
    ];

    const matched = selectMatchingNodes(mixedNodes, {
      pattern: 'api.{v1,v2}.!(user)',
      delimiter: '.',
    });

    expect(matched.map((n) => n.id)).toEqual(['api.v1.settings', 'api.v2.profile']);
  });
});
