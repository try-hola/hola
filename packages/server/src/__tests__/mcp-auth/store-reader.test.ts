/**
 * The readers of the Hola-written files: re-read on any change of identity, no
 * last-good reuse after a failure, recovery without a restart.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configReader, secretReader } from '../../mcp-auth/config-reader';
import { storeReader } from '../../mcp-auth/store-reader';
import { watchFile } from '../../mcp-auth/watched';
import { serializeAdapterConfig, serializeAdapterStore } from '../../services/core/mcp/adapter-codec';
import { configDoc, fakeToken, storeDoc, tokenRecord } from './fixtures';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'mcp-auth-reader-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Replace `path` the way Hola does: a temp file in the same directory, then rename. */
function replace(path: string, text: string): void {
  const temp = `${path}.next`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

describe('store.json', () => {
  const path = () => join(dir, 'store.json');

  test('reads and indexes a valid store', () => {
    writeFileSync(path(), serializeAdapterStore(storeDoc()));
    const r = storeReader(path())();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.store.revision).toBe(7);
  });

  test('a same-size rewrite through rename is seen (a revocation applies on the next request)', () => {
    const t = fakeToken();
    writeFileSync(path(), serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t, { revoked: false })] })));
    const read = storeReader(path());
    const before = read();
    expect(before.ok && before.value.tokens.get(t.id)?.revoked).toBe(false);
    const revoked = serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t, { revoked: true })] }));
    // `false` → `true` changes the length by one; lengthen a profile id by one to keep the size identical.
    const sameSize = serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t, { revoked: true })], profiles: ['dev', 'opsx'] }));
    expect(sameSize.length).toBe(serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t, { revoked: false })] })).length);
    expect(revoked.length).not.toBe(sameSize.length);
    replace(path(), sameSize);
    const after = read();
    expect(after.ok && after.value.tokens.get(t.id)?.revoked).toBe(true);
  });

  test('an in-place rewrite that keeps size and inode is seen through the timestamps', async () => {
    const t = fakeToken();
    const a = serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t)], revision: 7 }));
    const b = serializeAdapterStore(storeDoc({ tokens: [tokenRecord(t)], revision: 8 }));
    expect(a.length).toBe(b.length);
    writeFileSync(path(), a);
    const read = storeReader(path());
    expect(read().ok && (read() as { value: { store: { revision: number } } }).value.store.revision).toBe(7);
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(path(), b);
    expect((read() as { value: { store: { revision: number } } }).value.store.revision).toBe(8);
  });

  test('a missing file → ENOENT; no last-good copy is served after a failed re-read', () => {
    writeFileSync(path(), serializeAdapterStore(storeDoc()));
    const read = storeReader(path());
    expect(read().ok).toBe(true);
    unlinkSync(path());
    expect(read()).toEqual({ ok: false, code: 'ENOENT' });
    expect(read()).toEqual({ ok: false, code: 'ENOENT' });
  });

  test('an unparseable store and a wrong version are failures too, not the previous copy', () => {
    writeFileSync(path(), serializeAdapterStore(storeDoc()));
    const read = storeReader(path());
    expect(read().ok).toBe(true);
    replace(path(), '{ "version": 1');
    expect(read()).toEqual({ ok: false, code: 'invalid' });
    replace(path(), JSON.stringify({ ...JSON.parse(serializeAdapterStore(storeDoc())), version: 2 }));
    expect(read()).toEqual({ ok: false, code: 'invalid' });
  });

  test('a valid file after a failure is served without a restart', () => {
    const read = storeReader(path());
    expect(read()).toEqual({ ok: false, code: 'ENOENT' });
    writeFileSync(path(), serializeAdapterStore(storeDoc()));
    expect(read().ok).toBe(true);
    unlinkSync(path());
    expect(read().ok).toBe(false);
    replace(path(), serializeAdapterStore(storeDoc({ revision: 9 })));
    const back = read();
    expect(back.ok && back.value.store.revision).toBe(9);
  });

  test('an unreadable file reports its errno (permission denied is injected: root ignores file modes)', () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const fs = {
      signature: () => '1:1:1:1',
      read: () => {
        throw denied;
      },
    };
    expect(storeReader(path(), fs)()).toEqual({ ok: false, code: 'EACCES' });
  });

  test('the file is not re-parsed while its identity is unchanged', () => {
    writeFileSync(path(), serializeAdapterStore(storeDoc()));
    let parses = 0;
    const read = watchFile(path(), (text) => (parses++, text));
    read();
    read();
    read();
    expect(parses).toBe(1);
  });
});

describe('config.json and introspection.secret', () => {
  test('a valid config is read; an invalid config is a failure (the OAuth path 503s, the Hola-token path is unaffected)', () => {
    const path = join(dir, 'config.json');
    const read = configReader(path);
    expect(read()).toEqual({ ok: false, code: 'ENOENT' });
    writeFileSync(path, serializeAdapterConfig(configDoc()));
    const ok = read();
    expect(ok.ok && ok.value.oauth?.clientId).toBe('client-fake');
    replace(path, '{"version":1,"oauth":{}}');
    expect(read()).toEqual({ ok: false, code: 'invalid' });
    replace(path, serializeAdapterConfig(configDoc({ oauth: undefined })));
    const none = read();
    expect(none.ok && none.value.oauth).toBeUndefined();
  });

  test('the secret is trimmed; an empty file is a failure; a rotated secret is picked up', () => {
    const path = join(dir, 'introspection.secret');
    const read = secretReader(path);
    expect(read().ok).toBe(false);
    writeFileSync(path, 'fake-secret-one\n');
    expect(read()).toEqual({ ok: true, value: 'fake-secret-one' });
    replace(path, '\n');
    expect(read()).toEqual({ ok: false, code: 'invalid' });
    replace(path, 'fake-secret-two');
    expect(read()).toEqual({ ok: true, value: 'fake-secret-two' });
  });
});
