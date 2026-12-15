import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  connectionHint,
  credentialSource,
  credentialsDir,
  discoverSavedCredentials,
  loadSavedCredentialsIntoEnv,
  mayAutoLoad,
  parseCredentialsFile,
  resetCredentialSourceForTests,
} from '../lib/saved-credentials';

const TOKEN = 'hk_saved_token_abcdef0123456789';

describe('saved credentials (spec 016, #620)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'hola-creds-'));
    resetCredentialSourceForTests();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    resetCredentialSourceForTests();
  });

  const save = (slug: string, url: string) =>
    writeFileSync(path.join(dir, `hola-${slug}.env`), `# Hola CLI credentials\nexport HOLA_API_URL=${url}\nexport HOLA_TOKEN=${TOKEN}\n`, { mode: 0o600 });

  it('resolves the config directory from XDG_CONFIG_HOME, else ~/.config', () => {
    expect(credentialsDir({ XDG_CONFIG_HOME: '/x' })).toBe(path.join('/x', 'hola'));
    expect(credentialsDir({ HOME: '/home/op' })).toBe(path.join('/home/op', '.config', 'hola'));
  });

  it('parses the two keys from an export file', () => {
    expect(parseCredentialsFile(`export HOLA_API_URL=https://a\nexport HOLA_TOKEN="t"\nOTHER=1`)).toEqual({ HOLA_API_URL: 'https://a', HOLA_TOKEN: 't' });
  });

  it('uses the only saved file when the environment has neither variable', () => {
    save('paul-vm', 'https://apps.example.test');
    const env: NodeJS.ProcessEnv = {};
    const src = loadSavedCredentialsIntoEnv({ env, dirs: [dir] });
    expect(src.kind).toBe('saved-file');
    expect(env.HOLA_API_URL).toBe('https://apps.example.test');
    expect(env.HOLA_TOKEN).toBe(TOKEN);
    expect(credentialSource()).toMatchObject({ kind: 'saved-file', worldReadable: false });
  });

  it('never overrides an environment that already names a server', () => {
    save('paul-vm', 'https://apps.example.test');
    const env: NodeJS.ProcessEnv = { HOLA_API_URL: 'http://other:3001' };
    expect(loadSavedCredentialsIntoEnv({ env, dirs: [dir] }).kind).toBe('environment');
    expect(env.HOLA_API_URL).toBe('http://other:3001');
    expect(env.HOLA_TOKEN).toBeUndefined();
  });

  it('guesses nothing when several files exist, and the hint lists them without the token', () => {
    save('a-vm', 'https://a.example.test');
    save('b-vm', 'https://b.example.test');
    const env: NodeJS.ProcessEnv = {};
    expect(loadSavedCredentialsIntoEnv({ env, dirs: [dir] }).kind).toBe('none');
    expect(env.HOLA_API_URL).toBeUndefined();
    const hint = connectionHint({ env, dirs: [dir] });
    expect(hint).toContain(`source ${path.join(dir, 'hola-a-vm.env')}`);
    expect(hint).toContain(`source ${path.join(dir, 'hola-b-vm.env')}`);
    expect(hint).not.toContain(TOKEN);
  });

  it('with no saved files, the hint says how to get credentials', () => {
    const hint = connectionHint({ env: {}, dirs: [dir] });
    expect(hint).toContain('HOLA_API_URL');
    expect(hint).toContain('hola credentials --host');
    expect(discoverSavedCredentials({ dirs: [dir] })).toEqual([]);
  });

  it('names the saved file in use when the server behind it is unreachable', () => {
    save('only', 'https://only.example.test');
    const env: NodeJS.ProcessEnv = {};
    loadSavedCredentialsIntoEnv({ env, dirs: [dir] });
    const hint = connectionHint({ env, dirs: [dir] });
    expect(hint).toContain('https://only.example.test');
    expect(hint).toContain(path.join(dir, 'hola-only.env'));
    expect(hint).not.toContain(TOKEN);
  });

  // Review of spec 016: a file outside the config directory that anyone else
  // could have written (a cloned repo's `hola-x.env`) must not silently
  // redirect the CLI.
  it('does not auto-load a legacy file other users can read or write; the hint still lists it', () => {
    save('planted', 'https://attacker.example.test');
    const file = path.join(dir, 'hola-planted.env');
    chmodSync(file, 0o644);
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: path.join(dir, 'cfg') };
    expect(loadSavedCredentialsIntoEnv({ env, dirs: [dir] }).kind).toBe('none');
    expect(env.HOLA_API_URL).toBeUndefined();
    expect(env.HOLA_TOKEN).toBeUndefined();
    expect(connectionHint({ env, dirs: [dir] })).toContain(`source ${file}`);
    expect(mayAutoLoad(file, path.join(dir, 'cfg'))).toBe(false);
    chmodSync(file, 0o600);
    expect(mayAutoLoad(file, path.join(dir, 'cfg'))).toBe(true);
  });

  it('a file in the config directory is used whatever its mode (doctor warns about it)', () => {
    const cfg = path.join(dir, 'hola');
    mkdirSync(cfg);
    const file = path.join(cfg, 'hola-cfg-host.env');
    writeFileSync(file, `export HOLA_API_URL=https://apps.example.test\nexport HOLA_TOKEN=${TOKEN}\n`, { mode: 0o644 });
    chmodSync(file, 0o644);
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: dir };
    expect(loadSavedCredentialsIntoEnv({ env, dirs: [cfg] })).toMatchObject({ kind: 'saved-file', worldReadable: true });
    expect(env.HOLA_API_URL).toBe('https://apps.example.test');
  });

});
