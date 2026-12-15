import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FETCH_EXIT, buildFetchBundleCommand, classifyFetch, fetchFailureMessage } from '../lib/bundle-fetch';

const URL = 'https://github.com/try-hola/hola/releases/download/cli-v1.0.0/hola-compose-1.0.0.tar.gz';
const ZERO = '0'.repeat(64);

describe('buildFetchBundleCommand integrity check (spec 013)', () => {
  it('is byte-identical to the pre-013 command without an expected hash', () => {
    expect(buildFetchBundleCommand(URL, '/opt/hola')).toBe(
      [
        `d=/opt/hola`,
        `tmp=$(mktemp "\${TMPDIR:-/tmp}/hola-bundle.XXXXXX") || exit 41`,
        `trap 'rm -f "$tmp"' EXIT`,
        `curl -fsSL -o "$tmp" ${URL} || exit 42`,
        `own=--no-same-owner`,
        `tar "$own" --version >/dev/null 2>&1 || own=-o`,
        `tar xzf "$tmp" "$own" -C "$d" || exit 43`,
      ].join('; '),
    );
  });

  it('checks the hash after the download and before tar', () => {
    const cmd = buildFetchBundleCommand(URL, '/opt/hola', ZERO);
    const curl = cmd.indexOf('curl -fsSL');
    const hash = cmd.indexOf('sha256sum');
    const cmp = cmd.indexOf(`exit ${FETCH_EXIT.checksum}`);
    const tar = cmd.indexOf('tar xzf');
    expect(curl).toBeGreaterThan(-1);
    expect(hash).toBeGreaterThan(curl);
    expect(cmp).toBeGreaterThan(hash);
    expect(tar).toBeGreaterThan(cmp);
    expect(cmd).toContain('shasum -a 256');
    expect(cmd).toContain(`exit ${FETCH_EXIT.nohash}`);
  });

  it('rejects a malformed expected hash', () => {
    expect(() => buildFetchBundleCommand(URL, '/d', 'abc')).toThrow(/64 lowercase hex/);
    expect(() => buildFetchBundleCommand(URL, '/d', `${ZERO.slice(1)}'`)).toThrow();
  });

  it('classifies the new exit codes and explains them', () => {
    expect(classifyFetch(44)).toBe('checksum');
    expect(classifyFetch(45)).toBe('nohash');
    const ctx = { host: 'h', dir: '/d', ref: 'cli-v1', url: URL, code: 44, stderr: 'sha256 mismatch: got x' };
    expect(fetchFailureMessage('checksum', ctx)).toMatch(/does NOT match.*nothing was extracted/);
    expect(fetchFailureMessage('nohash', { ...ctx, code: 45 })).toMatch(/neither sha256sum nor shasum/);
  });
});

describe('buildFetchBundleCommand executed by sh with a stub curl', () => {
  // Build a real tar.gz, serve it via a stub `curl` on PATH, run the command.
  function setup(): { bin: string; dir: string; tarball: string; sha: string } {
    const root = mkdtempSync(join(tmpdir(), 'hola-fetch-'));
    const src = join(root, 'src');
    mkdirSync(src);
    writeFileSync(join(src, 'VERSION'), '1.0.0\n');
    const tarball = join(root, 'bundle.tar.gz');
    const t = spawnSync('tar', ['czf', tarball, '-C', src, 'VERSION']);
    expect(t.status).toBe(0);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    // curl -fsSL -o <out> <url>: copy the fixture to <out>.
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncp "${tarball}" "$3"\n`);
    chmodSync(join(bin, 'curl'), 0o755);
    const dir = join(root, 'dest');
    mkdirSync(dir);
    const sha = createHash('sha256').update(readFileSync(tarball)).digest('hex');
    return { bin, dir, tarball, sha };
  }

  function run(cmd: string, bin: string): number {
    const r = spawnSync('sh', ['-c', cmd], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return r.status ?? -1;
  }

  it('extracts when the hash matches', () => {
    const { bin, dir, sha } = setup();
    expect(run(buildFetchBundleCommand(URL, dir, sha), bin)).toBe(0);
    expect(readFileSync(join(dir, 'VERSION'), 'utf8')).toBe('1.0.0\n');
  });

  it('exits 44 and extracts nothing when the hash differs', () => {
    const { bin, dir } = setup();
    expect(run(buildFetchBundleCommand(URL, dir, ZERO), bin)).toBe(44);
    expect(existsSync(join(dir, 'VERSION'))).toBe(false);
  });
});
