import { describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

import { main } from '../launch/cli';
import { gifText, pngText, sanitizePaths, scanText } from '../launch/sanitize';

const ctx = { secrets: [] as string[], deny: [] as string[] };
const rules = (text: string, c = ctx) => scanText(text, 'f.md', c).map((f) => f.rule);

// Fixture values are assembled at run time so this file is not itself a finding.
const j = (...p: string[]) => p.join('');

describe('sanitize: text rules', () => {
  test('e-mail: personal addresses fail, documentation domains pass', () => {
    expect(rules(j('write to someone', '@', 'gmail.com'))).toEqual(['email']);
    expect(rules('write to ops@example.com or a@b.example or c@d.test')).toEqual([]);
    expect(rules('git@github.com:try-hola/hola.git')).toEqual([]);
  });

  test('IPv4: real addresses fail; documentation ranges, loopback and versions pass', () => {
    expect(rules(j('host at 10.', '1.2.3'))).toEqual(['ipv4']);
    expect(rules(j('host at 192.', '168.1.15'))).toEqual(['ipv4']);
    expect(rules('host at 192.0.2.10, 198.51.100.7, 203.0.113.9, 127.0.0.1, 0.0.0.0')).toEqual([]);
    expect(rules('bun 1.3.14 and cli-v0.11.0 and v1.2.3.4 and 1.2.3.4.5')).toEqual([]);
  });

  test('host names: IP-embedding, tailnet and private zones fail; documentation names pass', () => {
    expect(rules(j('https://apps.10.0.0.5', '.sslip.io/'))).toEqual(['hostname']);
    expect(rules(j('ssh box.tail1234', '.ts.net'))).toEqual(['hostname']);
    expect(rules(j('open http://nas', '.lan:8080'))).toEqual(['hostname']);
    expect(rules(j('router.home', '.arpa answers'))).toEqual(['hostname']);
    expect(rules('apps.hola.example, hola.test, <ip>.sslip.io, *.ts.net, settings.local.json, localhost, host.docker.internal')).toEqual([]);
  });

  test('private keys and tokens fail', () => {
    expect(rules(j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----'))).toEqual(['private-key']);
    expect(rules(j('-----BEGIN ', 'PRIVATE KEY-----'))).toEqual(['private-key']);
    expect(rules(j('gh', 'p_', 'a'.repeat(36)))).toEqual(['token']);
    expect(rules(j('github', '_pat_', 'A1'.repeat(15)))).toEqual(['token']);
    expect(rules(j('AK', 'IA', 'ABCDEFGHIJKLMNOP'))).toEqual(['token']);
    expect(rules(j('xo', 'xb-', '1234567890-abc'))).toEqual(['token']);
    expect(rules(j('ts', 'key-auth-', 'kAbCdEf123456-XyZ'))).toEqual(['token']);
    expect(rules(j('ey', 'JhbGciOiJIUzI1NiJ9', '.ey', 'JzdWIiOiIxMjM0NTYifQ', '.', 'abcdefghijk'))).toEqual(['token']);
    expect(rules(j('Authorization: Bear', 'er ', 'abcdefghijklmnopqrstuvwxyz0123'))).toEqual(['token']);
    expect(rules('Authorization: Bearer <key> and Bearer $HOLA_TOKEN')).toEqual([]);
  });

  test('the formats a first version missed fail too', () => {
    expect(rules(j('-----BEGIN ', 'PGP PRIVATE KEY BLOCK-----'))).toEqual(['private-key']);
    expect(rules(j('gh', 'o_', 'c'.repeat(36)))).toEqual(['token']);
    expect(rules(j('xo', 'xe-1-', 'a'.repeat(20)))).toEqual(['token']);
    expect(rules(j('https://hooks.', 'slack.com/services/', 'T0000/B0000/', 'X'.repeat(24)))).toEqual(['token']);
    expect(rules(j('np', 'm_', 'd'.repeat(36)))).toEqual(['token']);
    expect(rules(j('sk', '_live_', 'e'.repeat(24)))).toEqual(['token']);
    expect(rules(j('authorization: bear', 'er ', 'abcdefghijklmnopqrstuvwxyz0123'))).toEqual(['token']);
    expect(rules(j('JANE.DOE', '@', 'GMAIL.COM'))).toEqual(['email']);
    expect(rules(j('jürgen', '@', 'münchen.de'))).toEqual(['email']);
    expect(rules(j('https://admin:', 'hunter2pass', '@nas.example.com/'))).toEqual(['credential']);
    expect(rules('https://user:<password>@hola.example/ and https://user:${PW}@hola.example/')).toEqual([]);
  });

  test('IPv6: real addresses fail; documentation, loopback, mapped prefixes, times and paths pass', () => {
    expect(rules(j('tailnet address fd7a:', '115c:a1e0::1234'))).toEqual(['ipv6']);
    expect(rules(j('host fd12:3456:', '789a:1::1'))).toEqual(['ipv6']);
    expect(rules('2001:db8::10, ::1, ::ffff:192.0.2.1, at 10:30:00, std::vector, a::b, sha256:abcd')).toEqual([]);
  });

  test('credential assignments fail unless the value is a placeholder', () => {
    expect(rules(j('HOLA_API', '_KEY=', '3f9c2a7b1d4e'))).toEqual(['credential']);
    expect(rules(j('"pass', 'word": "', 'Tr0ub4dor&3x"'))).toEqual(['credential']);
    for (const ok of ['HOLA_API_KEY=<your-key>', 'token: ${HOLA_TOKEN}', 'password: ********', 'secret=changeme', 'api_key={{KEY}}', 'password: REDACTED'])
      expect(rules(ok)).toEqual([]);
  });

  test('home directories: real user names fail, generic ones pass', () => {
    expect(rules(j('/ho', 'me/jdoe/projects'))).toEqual(['home-path']);
    expect(rules(j('C:\\Us', 'ers\\jdoe\\x'))).toEqual(['home-path']);
    expect(rules('/home/user/hola and /home/runner/work and /Users/runner')).toEqual([]);
  });

  test('known secrets and deny-list terms fail without the value appearing in the report', () => {
    const secret = j('s3cr3t-', 'value-XYZ');
    const term = j('my', 'realdomain');
    const fs = scanText(`a ${secret} b, see ${term.toUpperCase()}.org`, 'f.md', { secrets: [secret], deny: [term] });
    expect(fs.map((f) => f.rule)).toEqual(['known-secret', 'deny-list']);
    const report = JSON.stringify(fs);
    expect(report).not.toContain(secret);
    expect(report.toLowerCase()).not.toContain(term);
    expect(fs[0]!.hint).toBe('known-secret #1');
  });

  test('hints never carry a whole match', () => {
    const tok = j('gh', 'p_', 'b'.repeat(36));
    const [f] = scanText(tok, 'f.md', ctx);
    expect(f!.hint).not.toContain(tok);
    expect(f!.line).toBe(1);
  });
});

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (...chunks: Buffer[]) => Buffer.concat([PNG_SIG, chunk('IHDR', Buffer.alloc(13)), ...chunks, chunk('IEND', Buffer.alloc(0))]);

function gif(comment: string): Buffer {
  const header = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0, 0, 0])]);
  const text = Buffer.from(comment, 'latin1');
  const ext = Buffer.concat([Buffer.from([0x21, 0xfe, text.length]), text, Buffer.from([0])]);
  const image = Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0]);
  return Buffer.concat([header, ext, image, Buffer.from([0x3b])]);
}

describe('sanitize: media', () => {
  const email = j('owner', '@', 'mail.org');
  test('PNG tEXt and zTXt chunks are read', () => {
    const p = png(
      chunk('tEXt', Buffer.concat([Buffer.from('Author\0', 'latin1'), Buffer.from(email)])),
      chunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync(Buffer.from(j('host 10.', '9.8.7')))])),
    );
    const t = pngText(p)!;
    expect(t.join('\n')).toContain(email);
    expect(t.join('\n')).toContain(j('10.', '9.8.7'));
  });

  test('GIF comment extensions are read', () => {
    expect(gifText(gif(email))!.join('\n')).toContain(email);
  });

  test('bytes appended after the PNG IEND or the GIF trailer, and private PNG chunks, are read', () => {
    const tail = Buffer.from(`\0appended ${email}\0`, 'latin1');
    expect(pngText(Buffer.concat([png(), tail]))!.join('\n')).toContain(email);
    expect(gifText(Buffer.concat([gif('ok'), tail]))!.join('\n')).toContain(email);
    expect(pngText(png(chunk('prVt', Buffer.from(`\0${email}\0`, 'latin1'))))!.join('\n')).toContain(email);
  });

  test('a directory scan: metadata findings, missing visible-text records, and the record itself is scanned', () => {
    const d = mkdtempSync(join(tmpdir(), 'sanitize-'));
    writeFileSync(join(d, 'a.png'), png(chunk('tEXt', Buffer.from(`Author\0${email}`, 'latin1'))));
    writeFileSync(join(d, 'a.png.visible.txt'), 'Your apps\nCatalog\n');
    writeFileSync(join(d, 'b.gif'), gif('made with a tool'));
    writeFileSync(join(d, 'c.png'), png());
    writeFileSync(join(d, 'c.png.visible.txt'), j('https://apps.10.0.0.5', '.sslip.io'));
    const fs = sanitizePaths([d], { base: d });
    expect(fs.map((f) => `${f.file}:${f.rule}`).sort()).toEqual(['a.png:email', 'b.gif:media-unrecorded', 'c.png.visible.txt:hostname']);
  });

  test('a clean directory passes; excluded files are not scanned', () => {
    const d = mkdtempSync(join(tmpdir(), 'sanitize-'));
    writeFileSync(join(d, 'shot.png'), png());
    writeFileSync(join(d, 'shot.png.visible.txt'), 'Your apps at apps.hola.example (192.0.2.10)\n');
    writeFileSync(join(d, 'secrets'), j('HOLA_API', '_KEY=', '3f9c2a7b1d4e'));
    expect(sanitizePaths([d], { exclude: [join(d, 'secrets')] })).toEqual([]);
  });
});

describe('launch sanitize: command line', () => {
  const quiet = <T>(f: () => T): { code: T; out: string } => {
    const lines: string[] = [];
    const log = spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const err = spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    try {
      return { code: f(), out: lines.join('\n') };
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  };
  const secret = j('Xk7', 'pQ2', 'vL9', 'mZ4');

  test('exit 0 clean, 1 on findings, and a known secret is never printed', () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'a.txt'), 'nothing to see\n');
    const priv = mkdtempSync(join(tmpdir(), 'private-'));
    writeFileSync(join(priv, 'secrets'), `${secret}\n`);
    expect(quiet(() => main(['sanitize', 'out', '--secrets-file', join(priv, 'secrets')], root, {})).code).toBe(0);
    writeFileSync(join(root, 'out', 'b.txt'), `admin key ${secret}\n`);
    const r = quiet(() => main(['sanitize', 'out', '--secrets-file', join(priv, 'secrets'), '--json'], root, {}));
    expect(r.code).toBe(1);
    expect(r.out).toContain('known-secret');
    expect(r.out).not.toContain(secret);
  });

  test('a secrets or deny file inside the repository is refused (exit 2), including via HOLA_SANITIZE_DENY_FILE', () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    writeFileSync(join(root, 'deny.txt'), 'someone\n');
    writeFileSync(join(root, 'a.txt'), 'x\n');
    expect(quiet(() => main(['sanitize', 'a.txt', '--deny-file', 'deny.txt'], root, {})).code).toBe(2);
    expect(quiet(() => main(['sanitize', 'a.txt', '--secrets-file', 'deny.txt'], root, {})).code).toBe(2);
    expect(quiet(() => main(['sanitize', 'a.txt'], root, { HOLA_SANITIZE_DENY_FILE: join(root, 'deny.txt') })).code).toBe(2);
  });

  test('usage errors exit 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    expect(quiet(() => main([], root, {})).code).toBe(2);
    expect(quiet(() => main(['sanitize'], root, {})).code).toBe(2);
    expect(quiet(() => main(['sanitize', 'missing'], root, {})).code).toBe(2);
    expect(quiet(() => main(['sanitize', '.', '--bogus'], root, {})).code).toBe(2);
    expect(quiet(() => main(['drafts', root], root, {})).code).toBe(2); // drafts inside the repository
    expect(quiet(() => main(['claims', 'nope'], root, {})).code).toBe(2);
  });
});
