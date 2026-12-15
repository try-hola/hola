/**
 * `bun run --cwd packages/release launch …` (spec 019, contracts/launch-cli.md).
 *
 *   launch claims check [--json]       registry valid, CLAIMS.md current, placeholder defined once
 *   launch claims render               rewrite docs/launch/CLAIMS.md (refuses an invalid registry)
 *   launch sanitize <path>... [--secrets-file F] [--deny-file F] [--json]
 *   launch drafts <dir> [--deny-file F] [--json]
 *
 * Relative paths are taken from the repository root (`bun run --cwd` moves the working
 * directory into the package). Exit 0 clean, 1 findings, 2 usage or unreadable input.
 */

import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkClaims, loadLedger, loadRegistry, RENDERED_PATH, renderClaims, validateRegistry } from './claims';
import { checkDrafts } from './drafts';
import { isInside, readList, sanitizePaths } from './sanitize';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const USAGE = [
  'usage: launch claims check [--json]',
  '       launch claims render',
  '       launch sanitize <path>... [--secrets-file F] [--deny-file F] [--json]',
  '       launch drafts <dir> [--deny-file F] [--json]',
].join('\n');

class UsageError extends Error {}

interface Parsed {
  positional: string[];
  json: boolean;
  secretsFile?: string;
  denyFile?: string;
}

function parse(argv: string[]): Parsed {
  const out: Parsed = { positional: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--json') out.json = true;
    else if (a === '--secrets-file' || a === '--deny-file') {
      const v = argv[++i];
      if (!v) throw new UsageError(`${a} needs a file`);
      if (a === '--secrets-file') out.secretsFile = v;
      else out.denyFile = v;
    } else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else out.positional.push(a);
  }
  return out;
}

const at = (root: string, p: string): string => (isAbsolute(p) ? p : join(root, p));

/** A private list file: must exist and must live outside the repository. */
function privateList(root: string, file: string | undefined, what: string): { values: string[]; path?: string } {
  if (!file) return { values: [] };
  const p = resolve(at(root, file));
  if (isInside(p, root)) throw new UsageError(`${what} ${file} is inside the repository; keep it private, outside the work tree`);
  if (!existsSync(p) || !statSync(p).isFile()) throw new UsageError(`${what} ${file} is not a readable file`);
  return { values: readList(p), path: p };
}

export function main(argv: string[], root = repoRoot, env: Record<string, string | undefined> = process.env): number {
  try {
    const [cmd, ...rest] = argv;
    const opts = parse(rest);
    opts.denyFile ??= env.HOLA_SANITIZE_DENY_FILE || undefined;

    if (cmd === 'claims') {
      const sub = opts.positional[0];
      if (sub === 'render') {
        const reg = loadRegistry(root);
        const issues = validateRegistry(root, reg, loadLedger(root));
        if (issues.length > 0) {
          for (const i of issues) console.error(`${i.where}: ${i.rule}: ${i.message}`);
          console.error(`refusing to render: ${issues.length} issue(s)`);
          return 1;
        }
        writeFileSync(join(root, RENDERED_PATH), renderClaims(reg));
        console.log(`wrote ${RENDERED_PATH} (${reg.claims.length} claims)`);
        return 0;
      }
      if (sub !== 'check') throw new UsageError('claims needs check or render');
      const issues = checkClaims(root);
      if (opts.json) console.log(JSON.stringify({ issues }, null, 2));
      else {
        for (const i of issues) console.log(`${i.where}: ${i.rule}: ${i.message}`);
        console.log(`${loadRegistry(root).claims.length} claim(s) checked, ${issues.length} issue(s)`);
      }
      return issues.length === 0 ? 0 : 1;
    }

    if (cmd === 'sanitize') {
      if (opts.positional.length === 0) throw new UsageError('sanitize needs at least one path');
      const secrets = privateList(root, opts.secretsFile, 'secrets file');
      const deny = privateList(root, opts.denyFile, 'deny file');
      const paths = opts.positional.map((p) => at(root, p));
      for (const p of paths) if (!existsSync(p)) throw new UsageError(`${p} does not exist`);
      const findings = sanitizePaths(paths, {
        secrets: secrets.values,
        deny: deny.values,
        exclude: [secrets.path, deny.path].filter((x): x is string => !!x),
        base: root,
      });
      if (opts.json) console.log(JSON.stringify({ findings }, null, 2));
      else {
        for (const f of findings) console.log(`${f.file}:${f.line}: ${f.rule}: ${f.hint}`);
        console.log(`${findings.length === 0 ? 'PASS' : 'FAIL'}: ${findings.length} finding(s)`);
      }
      return findings.length === 0 ? 0 : 1;
    }

    if (cmd === 'drafts') {
      const dir = opts.positional[0];
      if (!dir || opts.positional.length !== 1) throw new UsageError('drafts needs exactly one directory');
      const d = at(root, dir);
      if (!existsSync(d) || !statSync(d).isDirectory()) throw new UsageError(`${dir} is not a directory`);
      if (isInside(d, root)) throw new UsageError(`${dir} is inside the repository; drafts are private and stay outside it`);
      const deny = privateList(root, opts.denyFile, 'deny file');
      const r = checkDrafts(d, loadRegistry(root), loadLedger(root), { deny: deny.values });
      if (r.files.length === 0) throw new UsageError(`${dir} holds no Markdown drafts`);
      if (opts.json) console.log(JSON.stringify(r, null, 2));
      else {
        for (const i of r.issues) console.log(`${i.file}:${i.line}: ${i.rule}: ${i.message}`);
        for (const f of r.findings) console.log(`${f.file}:${f.line}: ${f.rule}: ${f.hint}`);
        console.log(`${r.files.length} draft(s) checked, ${r.issues.length} issue(s), ${r.findings.length} sanitize finding(s)`);
      }
      return r.issues.length + r.findings.length === 0 ? 0 : 1;
    }

    throw new UsageError(cmd ? `unknown command ${cmd}` : 'missing command');
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`launch: ${e.message}\n${USAGE}`);
      return 2;
    }
    console.error(`launch: ${(e as Error).message}`);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
