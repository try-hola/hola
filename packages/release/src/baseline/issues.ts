import type { IssueRow, Unverified } from './types';

export interface IssueSource {
  /** Read one issue via `gh api` (GET). Returns state and title. Throws on failure. */
  read(repo: 'hola' | 'apps', n: number): Promise<{ state: string; title: string }>;
}

export const ghIssueSource: IssueSource = {
  async read(repo, n) {
    const proc = Bun.spawn(['gh', 'api', '-X', 'GET', `repos/try-hola/${repo}/issues/${n}`, '--jq', '{state: .state, title: .title}'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`gh api issues/${n} failed: ${err.trim() || `exit ${code}`}`);
    return JSON.parse(out) as { state: string; title: string };
  },
};

/** Read every anchor. Any failure makes the whole section `unverified` (never a partial claim). */
export async function loadIssues(anchors: string[], source: IssueSource, now: string): Promise<IssueRow[] | Unverified> {
  const rows: IssueRow[] = [];
  try {
    for (const a of [...new Set(anchors)].sort()) {
      const m = /^(hola|apps)#(\d+)$/.exec(a);
      if (!m) throw new Error(`bad anchor ${a}`);
      const { state, title } = await source.read(m[1] as 'hola' | 'apps', Number(m[2]));
      rows.push({ anchor: a, state, title, readAt: now });
    }
    return rows;
  } catch (e) {
    return { status: 'unverified', error: (e as Error).message, at: now };
  }
}
