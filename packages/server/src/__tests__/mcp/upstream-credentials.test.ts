import { describe, expect, test } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { mcpPaths } from '../../services/core/mcp/types';
import { MockMcpUpstreamCredentials, RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';

const paths = mcpPaths('/data');
const SECRET = 'synthetic-upstream-credential-0001';
const file = (id: string) => `${paths.secretsDir}/${id}.token`;

describe('upstream credential files', () => {
  test('prepare writes secrets/<id>.token 0440 in the gateway group and reports ok; the verdict never carries the value', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    const verdict = await w.prepare('abcdefghij', SECRET);
    expect(verdict).toEqual({ ok: true });
    expect(JSON.stringify(verdict)).not.toContain(SECRET);
    expect(files.files.get(file('abcdefghij'))).toMatchObject({ content: SECRET, gid: 64990, mode: 0o440 });
    expect(files.dirs.get(paths.secretsDir)).toMatchObject({ gid: 64990 });
  });

  test('the file is rewritten only when the bytes change', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    await w.prepare('abcdefghij', SECRET);
    const writes = files.renames.length;
    await w.prepare('abcdefghij', SECRET);
    expect(files.renames.length).toBe(writes);
    await w.prepare('abcdefghij', `${SECRET}-rotated`);
    expect(files.renames.length).toBe(writes + 1);
    expect(files.files.get(file('abcdefghij'))!.content).toBe(`${SECRET}-rotated`);
  });

  test('an undefined or empty value is credential-unavailable and writes nothing', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    for (const v of [undefined, '']) expect(await w.prepare('abcdefghij', v)).toEqual({ ok: false, reason: 'credential-unavailable' });
    expect(files.files.size).toBe(0);
  });

  test('a malformed target id is refused before any path is built (no traversal)', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    for (const bad of ['../etc/passwd', 'ABCDEFGHIJ', 'abc', 'abcdefghij/x']) await expect(w.prepare(bad, SECRET)).rejects.toThrow();
    expect(files.files.size).toBe(0);
  });

  test('retain deletes every other *.token and leaves unrelated files alone', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    await w.prepare('abcdefghij', SECRET);
    await w.prepare('klmnopqrst', SECRET);
    await files.writeGroupFile(`${paths.secretsDir}/README`, 'x', 64990);
    await w.retain(['abcdefghij']);
    expect([...files.files.keys()].sort()).toEqual([`${paths.secretsDir}/README`, file('abcdefghij')]);
  });

  test('a failed write propagates and leaves the previous file intact', async () => {
    const files = new MockMcpFileStore();
    const w = new RealMcpUpstreamCredentials(files, paths);
    await w.prepare('abcdefghij', SECRET);
    files.failWrites = () => true;
    await expect(w.prepare('abcdefghij', 'other')).rejects.toThrow();
    expect(files.files.get(file('abcdefghij'))!.content).toBe(SECRET);
  });

  test('the Mock honours the same verdicts', async () => {
    const m = new MockMcpUpstreamCredentials();
    expect(await m.prepare('abcdefghij', SECRET)).toEqual({ ok: true });
    expect(await m.prepare('klmnopqrst', undefined)).toEqual({ ok: false, reason: 'credential-unavailable' });
  });
});
