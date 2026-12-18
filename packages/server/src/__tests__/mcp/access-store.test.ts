/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from Authentik and mutated copies of the access document */
/**
 * The canonical access store (spec 002 slice 04, contracts/mcp-access-service.md §
 * Canonical store): fails closed, strict parser, `0600` atomic writes, monotonic
 * `revision`, deterministic bytes.
 */
import { describe, test, expect } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import {
  McpAccessError,
  McpAccessStore,
  newEpoch,
  parseAccessFile,
  serializeAccessFile,
  type McpAccessFileV1,
} from '../../services/core/mcp/access-store';
import { mcpPaths } from '../../services/core/mcp/types';

const paths = mcpPaths('/data');
const SHA = `sha256:${'a'.repeat(64)}` as const;
const SHA_B = `sha256:${'b'.repeat(64)}` as const;

function file(over: Partial<McpAccessFileV1> = {}): McpAccessFileV1 {
  return {
    version: 1,
    epoch: 'e'.repeat(32),
    revision: 4,
    profiles: [
      {
        id: 'dev',
        name: 'Developers',
        grants: [{ deploymentId: 'notes-1a2b3c4d', endpointId: 'main', targetId: 'abcdefghij', tools: { kind: 'tools', names: ['search'] } }],
        createdAt: '2026-12-17T10:00:00Z',
        updatedAt: '2026-12-17T10:00:00Z',
      },
    ],
    bindings: [{ subject: SHA, userUuid: '11111111-2222-4333-8444-555555555555', profile: 'dev', boundAt: '2026-12-17T10:00:00Z' }],
    tokens: [{ id: 'abcdefghijkl', verifier: SHA_B, profile: 'dev', name: 'ci', createdAt: '2026-12-17T10:00:00Z', expiresAt: '2027-03-17T10:00:00Z' }],
    ...over,
  };
}

const json = (f: McpAccessFileV1): Record<string, unknown> => JSON.parse(serializeAccessFile(f)) as Record<string, unknown>;

describe('access store: opening', () => {
  test('an absent file is created with a fresh epoch and revision 0, written 0600', async () => {
    const files = new MockMcpFileStore();
    const store = new McpAccessStore(files, paths.access);
    const created = await store.open();
    expect(created).toEqual({ created: true });
    const f = store.current();
    expect(f.revision).toBe(0);
    expect(f.epoch).toMatch(/^[0-9a-f]{32}$/);
    expect(f.profiles).toEqual([]);
    const written = files.files.get(paths.access)!;
    expect(written.mode).toBe(0o600);
    expect(written.gid).toBeUndefined();
    expect(parseAccessFile(written.content)).toEqual(f);
  });

  test('two fresh stores mint different epochs', async () => {
    const a = new McpAccessStore(new MockMcpFileStore(), paths.access);
    const b = new McpAccessStore(new MockMcpFileStore(), paths.access);
    await a.open();
    await b.open();
    expect(a.current().epoch).not.toBe(b.current().epoch);
    expect(newEpoch()).toMatch(/^[0-9a-f]{32}$/);
  });

  test('a present, valid file is loaded as is and not rewritten', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, serializeAccessFile(file()));
    files.renames.length = 0;
    const store = new McpAccessStore(files, paths.access);
    expect(await store.open()).toEqual({ created: false });
    expect(store.current()).toEqual(file());
    expect(files.renames).toEqual([]);
  });

  test('an unparseable file is unavailable, never empty, and is left untouched', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, '{ not json');
    files.renames.length = 0;
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    expect(store.state().kind).toBe('unavailable');
    expect(() => store.current()).toThrow(McpAccessError);
    try {
      store.current();
    } catch (error) {
      expect((error as McpAccessError).code).toBe('MCP_ACCESS_STORE_UNAVAILABLE');
      expect((error as McpAccessError).status).toBe(503);
    }
    expect(files.renames).toEqual([]);
    expect(files.files.get(paths.access)!.content).toBe('{ not json');
  });

  test('an unreadable file (read throws) is unavailable', async () => {
    const files = new MockMcpFileStore();
    files.read = async () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    };
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    expect(store.state()).toEqual({ kind: 'unavailable', reason: 'read-failed' });
  });

  test('every mutation of an unavailable store fails with MCP_ACCESS_STORE_UNAVAILABLE and writes nothing', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, '[]');
    files.renames.length = 0;
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    let ran = false;
    await expect(
      store.mutate(() => {
        ran = true;
      }),
    ).rejects.toMatchObject({ code: 'MCP_ACCESS_STORE_UNAVAILABLE' });
    expect(ran).toBe(false);
    expect(files.renames).toEqual([]);
  });

  test('a repaired file is picked up by open() again', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, 'garbage');
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    expect(store.state().kind).toBe('unavailable');
    await files.writePrivateFile(paths.access, serializeAccessFile(file()));
    await store.open();
    expect(store.state().kind).toBe('ready');
  });

  test('a failure to create the first file leaves the store unavailable', async () => {
    const files = new MockMcpFileStore();
    files.failWrites = () => true;
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    expect(store.state()).toEqual({ kind: 'unavailable', reason: 'write-failed' });
  });
});

describe('access store: writes', () => {
  test('a mutation bumps revision by one and writes 0600 through writePrivateFile', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, serializeAccessFile(file()));
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    const out = await store.mutate((d) => {
      d.profiles[0]!.name = 'Renamed';
      return 'done';
    });
    expect(out).toBe('done');
    expect(store.current().revision).toBe(5);
    expect(store.current().profiles[0]!.name).toBe('Renamed');
    const written = files.files.get(paths.access)!;
    expect(written.mode).toBe(0o600);
    expect(parseAccessFile(written.content).revision).toBe(5);
  });

  test('a failed write leaves memory and disk at the previous revision', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, serializeAccessFile(file()));
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    files.failWrites = () => true;
    await expect(store.mutate((d) => void (d.profiles = []))).rejects.toThrow();
    expect(store.current().revision).toBe(4);
    expect(store.current().profiles).toHaveLength(1);
    files.failWrites = undefined;
    expect(parseAccessFile(files.files.get(paths.access)!.content).revision).toBe(4);
  });

  test('a mutation that throws is not written and not committed', async () => {
    const files = new MockMcpFileStore();
    await files.writePrivateFile(paths.access, serializeAccessFile(file()));
    files.renames.length = 0;
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    await expect(
      store.mutate((d) => {
        d.profiles = [];
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect(store.current().profiles).toHaveLength(1);
    expect(files.renames).toEqual([]);
  });

  test('concurrent mutations are serialized: each sees the previous one', async () => {
    const files = new MockMcpFileStore();
    const store = new McpAccessStore(files, paths.access);
    await store.open();
    await Promise.all([1, 2, 3].map((n) => store.mutate((d) => void d.profiles.push({ id: `p${n}`, name: `P${n}`, grants: [], createdAt: '2026-12-17T10:00:00Z', updatedAt: '2026-12-17T10:00:00Z' }))));
    expect(store.current().profiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(store.current().revision).toBe(3);
  });

  test('serialization is deterministic and sorted: same state, same bytes', () => {
    const shuffled = file({ profiles: [...file().profiles].reverse() });
    expect(serializeAccessFile(file())).toBe(serializeAccessFile(shuffled));
    expect(serializeAccessFile(file()).endsWith('}\n')).toBe(true);
    expect(parseAccessFile(serializeAccessFile(file()))).toEqual(file());
  });
});

describe('access store: the exhaustive parser', () => {
  const mutate = (fn: (j: Record<string, any>) => void): string => {
    const j = json(file()) as Record<string, any>;
    fn(j);
    return JSON.stringify(j);
  };
  const rejects = (name: string, fn: (j: Record<string, any>) => void) => test(`rejects ${name}`, () => expect(() => parseAccessFile(mutate(fn))).toThrow());

  test('accepts a valid document', () => expect(parseAccessFile(serializeAccessFile(file()))).toEqual(file()));
  rejects('an unknown top-level key', (j) => void (j.extra = 1));
  rejects('an unknown version', (j) => void (j.version = 2));
  rejects('a malformed epoch', (j) => void (j.epoch = 'XYZ'));
  rejects('a negative revision', (j) => void (j.revision = -1));
  rejects('an unknown key on a profile', (j) => void (j.profiles[0].owner = 'x'));
  rejects('a reserved profile id (none)', (j) => void (j.profiles[0].id = 'none'));
  rejects('a reserved profile id (hola-*)', (j) => void (j.profiles[0].id = 'hola-admin'));
  rejects('a malformed profile id', (j) => void (j.profiles[0].id = 'Bad Id'));
  rejects('a duplicate profile id', (j) => void j.profiles.push({ ...j.profiles[0] }));
  rejects('a profile name over 64 characters', (j) => void (j.profiles[0].name = 'x'.repeat(65)));
  rejects('a grant with a malformed target id', (j) => void (j.profiles[0].grants[0].targetId = 'NOPE'));
  rejects('a grant with an unknown tool scope kind', (j) => void (j.profiles[0].grants[0].tools = { kind: 'some' }));
  rejects('a tool name outside the grammar', (j) => void (j.profiles[0].grants[0].tools.names = ['a b']));
  rejects('duplicate tool names', (j) => void (j.profiles[0].grants[0].tools.names = ['a', 'a']));
  rejects('an all scope without acknowledgedAt', (j) => void (j.profiles[0].grants[0].tools = { kind: 'all' }));
  rejects('a duplicate grant for one target', (j) => void j.profiles[0].grants.push({ ...j.profiles[0].grants[0] }));
  rejects('a duplicate subject binding', (j) => void j.bindings.push({ ...j.bindings[0], userUuid: '99999999-2222-4333-8444-555555555555' }));
  rejects('a binding with a malformed subject', (j) => void (j.bindings[0].subject = 'sha256:short'));
  rejects('a binding naming a missing profile', (j) => void (j.bindings[0].profile = 'ghost'));
  rejects('a token without expiresAt', (j) => void delete j.tokens[0].expiresAt);
  rejects('a token with a malformed verifier', (j) => void (j.tokens[0].verifier = 'sha256:ZZ'));
  rejects('a token with a malformed id', (j) => void (j.tokens[0].id = 'UPPERCASE123'));
  rejects('a duplicate token id', (j) => void j.tokens.push({ ...j.tokens[0] }));
  rejects('a token with an unknown revoke reason', (j) => void ((j.tokens[0].revokedAt = '2026-12-18T00:00:00Z'), (j.tokens[0].revokedReason = 'because')));
  rejects('a token with a revoke reason but no revokedAt', (j) => void (j.tokens[0].revokedReason = 'operator'));
  rejects('a token naming a missing profile', (j) => void (j.tokens[0].profile = 'ghost'));
  rejects('an unknown key on a token', (j) => void (j.tokens[0].secret = 'x'));
  test('rejects non-JSON and non-objects', () => {
    expect(() => parseAccessFile('nope')).toThrow();
    expect(() => parseAccessFile('[]')).toThrow();
    expect(() => parseAccessFile('null')).toThrow();
  });
  test('a profile-deleted token whose profile is gone is still a valid record', () => {
    // Deleting a profile revokes its tokens but the records stay for history.
    const f = file();
    f.tokens[0]!.revokedAt = '2026-12-18T00:00:00Z';
    f.tokens[0]!.revokedReason = 'profile-deleted';
    f.tokens[0]!.profile = 'gone';
    expect(() => parseAccessFile(serializeAccessFile(f))).not.toThrow();
  });
});
