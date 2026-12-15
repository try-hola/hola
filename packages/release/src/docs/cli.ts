import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkDocs } from './check';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function main(argv: string[], root = repoRoot): number {
  if (argv[0] !== 'check') {
    console.error('usage: docs check [--json]');
    return 2;
  }
  const json = argv.includes('--json');
  let report;
  try {
    report = checkDocs(root);
  } catch (e) {
    console.error(`docs check failed: ${(e as Error).message}`);
    return 2;
  }
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const i of report.issues) console.log(`${i.file}:${i.line}: ${i.rule}: ${i.message}`);
    console.log(
      `${report.files.length} document(s) checked, ${report.issues.length} issue(s), ${report.externalLinks.length} external link(s) not fetched`,
    );
  }
  return report.issues.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
