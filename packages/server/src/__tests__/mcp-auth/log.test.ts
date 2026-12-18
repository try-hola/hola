import { describe, expect, test } from 'bun:test';

import { decisionLine, eventLine, newCorrelationId } from '../../mcp-auth/log';

describe('adapter log lines', () => {
  test('a decision line carries only the whitelisted fields, even when the entry object carries more', () => {
    const entry = {
      time: '2026-06-01T12:00:00Z',
      correlationId: newCorrelationId(),
      status: 200,
      profile: 'dev',
      principal: 'token:abcdefghijkl',
      tokenId: 'abcdefghijkl',
      via: 'hola-token',
      revision: 4,
      latencyMs: 3,
      // Never part of the contract; a careless caller must not be able to leak them.
      authorization: 'Bearer hola_mcp_abcdefghijkl_SECRETSECRETSECRETSECRETSECRETSECRETSECRET',
      secret: 'synthetic-introspection-secret',
      sub: '11111111-2222-4333-8444-555555555555',
    };
    const line = decisionLine(entry);
    expect(Object.keys(JSON.parse(line)).sort()).toEqual(['correlationId', 'event', 'latencyMs', 'principal', 'profile', 'revision', 'status', 'time', 'tokenId', 'via']);
    for (const forbidden of ['SECRETSECRET', 'synthetic-introspection-secret', '11111111-2222', 'authorization']) expect(line).not.toContain(forbidden);
  });

  test('an event line is a fixed event name and a reason code', () => {
    expect(Object.keys(JSON.parse(eventLine('usage-error', 'usage-unreadable'))).sort()).toEqual(['event', 'reason', 'time']);
  });

  test('correlation ids are random, 16 hex characters', () => {
    const a = newCorrelationId();
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(newCorrelationId()).not.toBe(a);
  });
});
