import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
const mode = process.argv[2];

if (mode !== '--write' && mode !== '--check') {
  console.error('Usage: bun bin/format.mjs --write|--check');
  process.exit(2);
}

const base = process.env.FORMAT_BASE || git('merge-base', 'HEAD', 'origin/main');
const changed = git('diff', '--name-only', '--diff-filter=ACMRT', '-z', base, '--');
const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
const paths = [...new Set([...changed.split('\0'), ...untracked.split('\0')])].filter(
  (path) =>
    (path.startsWith('packages/') || path.startsWith('bin/') || !path.includes('/')) &&
    /\.(?:[cm]?js|jsx|[cm]?ts|tsx|css|scss)$/.test(path),
);

if (paths.length === 0) {
  console.log('No changed source files to format.');
  process.exit(0);
}

const result = spawnSync('prettier', [mode, '--', ...paths], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
