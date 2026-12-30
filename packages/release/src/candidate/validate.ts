import type { Violation } from '../ledger/validate';
import { canonicalFingerprint } from './fingerprint';
import { ARTIFACT_IDS, recordRefs } from './types';
import type { CandidateFreeze } from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const KINDS = ['commit', 'tag', 'digest'];
const RESULTS = ['present', 'missing', 'unverified'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * Validates a freeze record. Returns every violation; never throws on malformed input. Rule ids
 * follow data-model.md section 2: shape, tag, artifacts, digest, bundles, fingerprint,
 * verification-coverage. Each message names the offending field path.
 */
export function validateCandidate(input: unknown): Violation[] {
  const out: Violation[] = [];
  const err = (path: string, rule: string, message: string) => out.push({ path, rule, message, severity: 'error' });

  if (!isObj(input)) {
    err('$', 'shape', 'candidate record must be a JSON object');
    return out;
  }
  const r = input;
  const shapeStart = out.length;

  if (r.schemaVersion !== 1) err('schemaVersion', 'shape', 'schemaVersion must be 1');
  if (typeof r.frozenOn !== 'string' || !DATE_RE.test(r.frozenOn))
    err('frozenOn', 'shape', 'frozenOn must be YYYY-MM-DD');
  if (r.version !== null && (typeof r.version !== 'string' || !VERSION_RE.test(r.version)))
    err('version', 'shape', 'version must be null or x.y.z');
  if (r.tagToBe !== null && typeof r.tagToBe !== 'string') err('tagToBe', 'shape', 'tagToBe must be null or a string');
  if (r.tagReason !== undefined && !nonEmpty(r.tagReason))
    err('tagReason', 'shape', 'tagReason must be a non-empty string when present');
  if (r.buildTag !== undefined && !nonEmpty(r.buildTag))
    err('buildTag', 'shape', 'buildTag must be a non-empty string when present');

  const platform = isObj(r.platform) ? r.platform : null;
  if (!platform) err('platform', 'shape', 'platform must be an object');
  else {
    if (platform.repo !== 'try-hola/hola') err('platform.repo', 'shape', 'platform.repo must be try-hola/hola');
    if (typeof platform.commit !== 'string' || !SHA40_RE.test(platform.commit))
      err('platform.commit', 'shape', 'platform.commit must be 40 lowercase hex characters');
  }
  const catalog = isObj(r.catalog) ? r.catalog : null;
  if (!catalog) err('catalog', 'shape', 'catalog must be an object');
  else {
    if (catalog.repo !== 'try-hola/apps') err('catalog.repo', 'shape', 'catalog.repo must be try-hola/apps');
    if (typeof catalog.commit !== 'string' || !SHA40_RE.test(catalog.commit))
      err('catalog.commit', 'shape', 'catalog.commit must be 40 lowercase hex characters');
    if (!Array.isArray(catalog.bundles)) err('catalog.bundles', 'shape', 'catalog.bundles must be an array');
  }
  if (!Array.isArray(r.artifacts)) err('artifacts', 'shape', 'artifacts must be an array');
  if (typeof r.fingerprint !== 'string' || !HEX64_RE.test(r.fingerprint))
    err('fingerprint', 'shape', 'fingerprint must be 64 lowercase hex characters');

  const v = r.verification;
  if (v !== null && v !== undefined) {
    if (!isObj(v)) err('verification', 'shape', 'verification must be null or an object');
    else {
      if (typeof v.checkedOn !== 'string' || !DATE_RE.test(v.checkedOn))
        err('verification.checkedOn', 'shape', 'checkedOn must be YYYY-MM-DD');
      if (!nonEmpty(v.command)) err('verification.command', 'shape', 'command must be a non-empty string');
      if (!Array.isArray(v.refs)) err('verification.refs', 'shape', 'refs must be an array');
      else {
        v.refs.forEach((x, i) => {
          const p = `verification.refs[${i}]`;
          if (!isObj(x)) return err(p, 'shape', 'verification ref must be an object');
          if (!nonEmpty(x.ref)) err(`${p}.ref`, 'shape', 'ref must be a non-empty string');
          if (typeof x.kind !== 'string' || !KINDS.includes(x.kind))
            err(`${p}.kind`, 'shape', `kind must be one of ${KINDS.join('|')}`);
          if (typeof x.result !== 'string' || !RESULTS.includes(x.result))
            err(`${p}.result`, 'shape', `result must be one of ${RESULTS.join('|')}`);
        });
      }
    }
  } else if (v === undefined)
    err('verification', 'shape', 'verification must be present (null until candidate verify has run)');

  // tag
  if (r.version === null && r.tagToBe !== null && r.tagToBe !== undefined)
    err('tagToBe', 'tag', 'tagToBe must be null while version is null');
  if (r.tagToBe === null && !nonEmpty(r.tagReason))
    err('tagReason', 'tag', 'tagReason is required when tagToBe is null');
  if (typeof r.version === 'string' && r.tagToBe !== `cli-v${r.version}`)
    err('tagToBe', 'tag', `tagToBe must be cli-v${r.version} for version ${r.version}`);
  if (typeof r.buildTag === 'string') {
    if (typeof r.version !== 'string')
      err('buildTag', 'tag', 'buildTag needs a version: it names a pre-release of that version');
    else if (!new RegExp(`^cli-v${r.version.replace(/\./g, '\\.')}-[0-9A-Za-z][0-9A-Za-z.]*$`).test(r.buildTag)) {
      err(
        'buildTag',
        'tag',
        `buildTag must be a pre-release of ${r.version} (cli-v${r.version}-rc.N), got ${r.buildTag}`,
      );
    }
  }

  // artifacts
  if (Array.isArray(r.artifacts)) {
    const seen = new Set<string>();
    const ids: string[] = [];
    r.artifacts.forEach((a, i) => {
      const p = `artifacts[${i}]`;
      if (!isObj(a)) return err(p, 'artifacts', 'artifact must be an object');
      const id = typeof a.id === 'string' ? a.id : '';
      if (!(ARTIFACT_IDS as readonly string[]).includes(id))
        err(`${p}.id`, 'artifacts', `unknown artifact id ${JSON.stringify(a.id)}`);
      else if (seen.has(id)) err(`${p}.id`, 'artifacts', `duplicate artifact id ${id}`);
      seen.add(id);
      ids.push(id);
      if (a.state === 'notBuilt') {
        if (!nonEmpty(a.reason)) err(`${p}.reason`, 'artifacts', `notBuilt artifact ${id} needs a reason`);
      } else if (a.state === 'built') {
        if (typeof a.checksum !== 'string' || !DIGEST_RE.test(a.checksum))
          err(`${p}.checksum`, 'artifacts', `built artifact ${id} needs a sha256:<64 hex> checksum`);
      } else err(`${p}.state`, 'artifacts', 'state must be built or notBuilt');
    });
    for (const id of ARTIFACT_IDS) if (!seen.has(id)) err('artifacts', 'artifacts', `missing artifact ${id}`);
    const sorted = [...ids].sort();
    if (ids.length === sorted.length && ids.some((x, i) => x !== sorted[i]))
      err('artifacts', 'artifacts', 'artifacts must be sorted by id');
  }

  // bundles and digest
  if (catalog && Array.isArray(catalog.bundles)) {
    const keys: string[] = [];
    catalog.bundles.forEach((b, i) => {
      const p = `catalog.bundles[${i}]`;
      if (!isObj(b)) return err(p, 'bundles', 'bundle must be an object');
      if (!nonEmpty(b.app)) err(`${p}.app`, 'bundles', 'app must be a non-empty string');
      if (!nonEmpty(b.version)) err(`${p}.version`, 'bundles', 'version must be a non-empty string');
      if (b.channel !== 'stable' && b.channel !== 'beta')
        err(`${p}.channel`, 'bundles', 'channel must be stable or beta');
      if (typeof b.oci !== 'string' || !b.oci.startsWith('ghcr.io/'))
        err(`${p}.oci`, 'bundles', 'oci must be a ghcr.io/ reference');
      keys.push(`${String(b.app)}\u0000${String(b.version)}`);
      if (b.digest === null) {
        if (!nonEmpty(b.digestReason))
          err(`${p}.digestReason`, 'digest', 'digestReason is required when digest is null');
      } else if (typeof b.digest !== 'string' || !DIGEST_RE.test(b.digest)) {
        err(`${p}.digest`, 'digest', 'digest must be null or sha256:<64 hex>');
      } else if (b.digestReason !== undefined) {
        err(`${p}.digestReason`, 'digest', 'digestReason must be absent when digest is present');
      }
    });
    const seen = new Set<string>();
    keys.forEach((k, i) => {
      if (seen.has(k)) err(`catalog.bundles[${i}]`, 'bundles', `duplicate bundle ${k.replace('\u0000', '@')}`);
      seen.add(k);
    });
    if (keys.some((k, i) => i > 0 && k < keys[i - 1]!))
      err('catalog.bundles', 'bundles', 'bundles must be sorted by app, then version');
  }

  // Semantic rules need a structurally sound record.
  if (out.length > shapeStart && out.some((x) => x.rule === 'shape')) return out;
  const rec = r as unknown as CandidateFreeze;
  if (rec.fingerprint !== canonicalFingerprint(rec)) {
    err('fingerprint', 'fingerprint', `fingerprint does not match the record (expected ${canonicalFingerprint(rec)})`);
  }
  if (rec.verification) {
    const named = new Set(recordRefs(rec).map((x) => x.ref));
    const verified = new Set(rec.verification.refs.map((x) => x.ref));
    rec.verification.refs.forEach((x, i) => {
      if (!named.has(x.ref))
        err(`verification.refs[${i}].ref`, 'verification-coverage', `${x.ref} is not a ref named by the record`);
    });
    for (const n of named)
      if (!verified.has(n))
        err('verification.refs', 'verification-coverage', `record ref ${n} has no verification result`);
  }
  return out;
}

/**
 * Why a record is not a frozen candidate (empty = frozen): any notBuilt artifact, an unresolved
 * bundle digest, no tag, no verification, or any ref that is not present.
 */
export function frozenProblems(record: CandidateFreeze): string[] {
  const out: string[] = [];
  if (record.tagToBe === null) out.push(`tagToBe is null: ${record.tagReason ?? 'candidate version not chosen'}`);
  for (const a of record.artifacts) if (a.state === 'notBuilt') out.push(`artifact ${a.id} is notBuilt: ${a.reason}`);
  const unresolved = record.catalog.bundles.filter((b) => b.digest === null).length;
  if (unresolved > 0) out.push(`${unresolved} catalog bundle digest(s) unresolved`);
  if (record.verification === null) out.push('refs not verified: run candidate verify');
  else {
    for (const x of record.verification.refs)
      if (x.result !== 'present') out.push(`ref ${x.ref} is ${x.result}${x.detail ? `: ${x.detail}` : ''}`);
  }
  return out;
}
