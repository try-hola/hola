/**
 * Spec 002, slice 07 (T802): the shape of the frozen-candidate record the MCP qualification run
 * re-resolves before it starts. Hermetic: it checks the committed file, not any registry.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = join(import.meta.dir, '../../../../../specs/002-mcp-aggregation/qualification/freeze.json');

const DIGEST_REF = /^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

type Ref = string | { unresolved: string };
interface Freeze {
  frozenAt: string;
  candidate: { tag: string; commit: string };
  platformImages: Record<string, Ref>;
  bundles: { app: string; version: string; oci: Ref; upstreamImages: Ref[] }[];
  clients: { name: string; version: string; harness?: boolean }[];
  appsCommit: string;
}

const isRef = (v: unknown): boolean =>
  typeof v === 'string'
    ? DIGEST_REF.test(v)
    : typeof v === 'object' &&
      v !== null &&
      typeof (v as { unresolved?: unknown }).unresolved === 'string' &&
      (v as { unresolved: string }).unresolved.length > 0;

const problems = (f: Freeze): string[] => {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}/.test(f.frozenAt)) out.push('frozenAt');
  if (!/^cli-v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(f.candidate?.tag ?? '')) out.push('candidate.tag');
  if (!COMMIT.test(f.candidate?.commit ?? '')) out.push('candidate.commit');
  if (!COMMIT.test(f.appsCommit ?? '')) out.push('appsCommit');
  for (const name of ['server', 'web', 'agentgateway', 'authentik', 'traefik'])
    if (!isRef(f.platformImages?.[name])) out.push(`platformImages.${name}`);
  for (const [name, ref] of Object.entries(f.platformImages ?? {})) if (!isRef(ref)) out.push(`platformImages.${name}`);
  for (const b of f.bundles ?? []) {
    if (!isRef(b.oci)) out.push(`bundles.${b.app}.oci`);
    for (const image of b.upstreamImages) if (!isRef(image)) out.push(`bundles.${b.app}.upstreamImages`);
  }
  for (const app of ['omnigraph', 'hindsight']) if (!f.bundles?.some((b) => b.app === app)) out.push(`bundles.${app}`);
  return [...new Set(out)];
};

const freeze = (): Freeze => JSON.parse(readFileSync(FILE, 'utf8')) as Freeze;

describe('qualification/freeze.json', () => {
  test('every reference is name@sha256 or says why it is unresolved; the candidate is a cli-v tag', () => {
    expect(problems(freeze())).toEqual([]);
  });

  test('the check fails on a moving tag, a short digest, a bad candidate and a silent gap', () => {
    const good = freeze();
    const perturbed: [string, Freeze][] = [
      ['platformImages.traefik', { ...good, platformImages: { ...good.platformImages, traefik: 'traefik:v3.5.6' } }],
      ['platformImages.server', { ...good, platformImages: { ...good.platformImages, server: 'x@sha256:abc' } }],
      ['platformImages.web', { ...good, platformImages: { ...good.platformImages, web: { unresolved: '' } } }],
      ['candidate.tag', { ...good, candidate: { ...good.candidate, tag: 'latest' } }],
      ['bundles.omnigraph', { ...good, bundles: good.bundles.filter((b) => b.app !== 'omnigraph') }],
    ];
    for (const [want, f] of perturbed) expect(problems(f)).toContain(want);
  });

  test('the gateway pin in the record is the one the server ships', () => {
    const pin = readFileSync(join(import.meta.dir, '../../../platform-images/agentgateway/Dockerfile'), 'utf8').match(
      /sha256:[0-9a-f]{64}/,
    )![0];
    expect(String(freeze().platformImages.agentgateway)).toContain(pin);
  });
});
