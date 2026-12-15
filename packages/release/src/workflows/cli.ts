/**
 * `bun run --cwd packages/release workflows <dir> [--id-token <file>...]`
 * Prints workflow hardening findings for a directory; exit 1 when any exist.
 */
import { lintWorkflows } from './lint';

export function main(argv: string[]): number {
  const dir = argv[0];
  if (!dir) {
    console.error('usage: workflows <dir> [--id-token <workflow-file>]...');
    return 2;
  }
  const idTokenAllowed: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--id-token' && argv[i + 1]) idTokenAllowed.push(argv[++i]!);
  }
  const { files, findings } = lintWorkflows(dir, { idTokenAllowed });
  for (const f of findings) console.log(`${f.file}: ${f.rule}: ${f.detail}`);
  console.log(`${files.length} workflow(s), ${findings.length} finding(s)`);
  return findings.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
