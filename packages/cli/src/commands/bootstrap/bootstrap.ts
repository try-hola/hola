import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { clackPrompter, PromptCancelled, type Prompter } from '../../install/prompter';
import { parseEnv, renderEnv, schemaTemplate } from '../../install/render-env';
import { secretKeys, type ConfigMap } from '../../install/schema';
import { runWizard, WizardError } from '../../install/wizard';
import type { CheckResult } from '../../install/checks';
import { buildFetchBundleCommand, classifyFetch, fetchFailureMessage } from '../../lib/bundle-fetch';
import {
  defaultReleaseVerifier,
  ReleaseVerificationError,
  verifyComposeArchive,
  type ReleaseVerifier,
} from '../../lib/release-verify';

import { evaluateHostPreflight, formatCheckProblems, hostRequirementsProbe, publishedPorts } from '../../lib/host-preflight';
import { remoteFailureMessage } from '../../lib/remote-failure';
import { credentialsDir } from '../../lib/saved-credentials';
import { systemRunner, type Runner } from '../../lib/runner';
import { shq } from '../../lib/shell-quote';
import { createSpinner, formatComposeLine, parseComposePs, renderContainerTable, colors } from '../../lib/ui';
import { handoffCredentials, StepTimeout } from '../credentials/credentials';
import { buildVerifyCommand, interpretVerify, verifyMessage } from './verify';
import { CLI_VERSION } from '../../version';

export interface BootstrapOptions {
  host?: string;
  repo?: string;
  ref?: string;
  /** Override the compose-bundle download URL (defaults to the release asset for this CLI version). */
  tarballUrl?: string;
  dir?: string;
  envFile?: string;
  skipChecks?: boolean;
  /**
   * Wipe an existing install and reinstall from scratch. `bootstrap` is a
   * fresh-install command and refuses a host that already has a Hola `.env` or
   * Hola volumes (a re-run would rotate install.sh's host-generated AUTHENTIK_*
   * secrets while the persistent volumes keep the originals, bricking SSO — #351);
   * the config-preserving path is `hola update`. `--reinstall` is the deliberate
   * escape hatch: it resets the stateful volumes (Postgres, Authentik, hola-data)
   * so the freshly-generated secrets and the volumes move together.
   */
  reinstall?: boolean;
  /**
   * Explicit per-invocation opt-in (spec 013): install a release that is
   * unsigned (legacy, e.g. cli-v0.10.0) or whose signature cannot be evaluated.
   * A FAILED verification (tampering, wrong signer) is never overridable.
   */
  allowUnverified?: boolean;
  dryRun?: boolean;
  json?: boolean;
}

export interface BootstrapResult {
  host: string;
  dir: string;
  ref: string;
  steps: string[];
}

class BootstrapAbort extends Error {}

const DEFAULT_REPO = 'https://github.com/try-hola/hola.git';
const DEFAULT_DIR = '/opt/hola';

/** Strip a leading `cli-v` from a release tag to get the bare version (cli-v0.3.0 → 0.3.0). */
function versionFromRef(ref: string): string {
  return ref.startsWith('cli-v') ? ref.slice('cli-v'.length) : ref;
}

/** Per-run OpenSSH control-socket path for connection multiplexing (#181). */
function sshControlPath(): string {
  return path.join(os.tmpdir(), `hola-boot-${process.pid}-${Date.now().toString(36)}.sock`);
}

/**
 * OpenSSH connection-sharing args so every bootstrap step reuses one
 * authenticated master connection (#181). `bootstrap` opens ~5 SSH connections
 * (preflight → fetch → write .env → install → verify); without sharing each
 * authenticates independently — invisible with keys/agent, but ~5 password
 * prompts otherwise, plus a full TCP+handshake per step.
 *
 * `ControlMaster=auto` degrades gracefully: if a master can't be established
 * (platform without socket support, `ControlPath` too long), each `ssh` simply
 * opens its own direct connection instead of failing. `ControlPersist` keeps the
 * master briefly alive across the short gaps between steps; it is torn down
 * explicitly at the end of the run (`ssh -O exit`).
 */
export function sshMultiplexArgs(controlPath: string): string[] {
  return ['-o', 'ControlMaster=auto', '-o', `ControlPath=${controlPath}`, '-o', 'ControlPersist=60'];
}

/** Derive the GitHub release-download base from a clone URL (…/hola.git → …/hola). */
function releaseBase(repo: string): string {
  return repo.replace(/\.git$/, '');
}

/**
 * End-to-end remote install: collect config (wizard or --env-file), then over SSH
 * preflight the host, download the version-pinned compose bundle, write the .env
 * (streamed via stdin so secrets never hit argv), run scripts/install.sh (which
 * pulls the published images), and verify. Returns the result, or undefined on
 * failure (after setting a non-zero exit code).
 */
/**
 * Whether a parsed `.env` actually looks like a Hola install config. Detection
 * finds a file by name/existence alone, so an unrelated project's `.env` sitting
 * in the cwd (or in `packages/compose/`) would otherwise be offered for reuse —
 * and, if accepted, streamed to the host as the Hola config (#345). Every Hola
 * config the wizard writes carries the `HOLA_`-prefixed dashboard/base domain;
 * that prefix makes a false positive from a foreign `.env` effectively
 * impossible, while still recognizing a hand-trimmed but genuine Hola file.
 */
function looksLikeHolaConfig(config: ConfigMap): boolean {
  return !!config.HOLA_DOMAIN?.trim() || !!config.HOLA_BASE_DOMAIN?.trim();
}

/** First existing `.env` a freshly-run `hola init` would have written, or null. */
async function defaultFindEnvFile(): Promise<string | null> {
  const candidates = [
    path.resolve(process.cwd(), 'packages/compose/.env'),
    path.resolve(process.cwd(), '.env'),
  ];
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export async function runBootstrap(
  opts: BootstrapOptions,
  injected?: {
    prompter?: Prompter;
    runner?: Runner;
    /** Build the runner from the SSH-multiplexing args; defaults to `systemRunner`. Injectable for tests. */
    makeRunner?: (extraSshArgs: string[]) => Runner;
    checks?: (c: ConfigMap) => Promise<CheckResult[]>;
    /** Locate a reusable .env (defaults to the init-produced compose/.env); injectable for tests. */
    findEnvFile?: () => Promise<string | null>;
    /** Directory the local CLI-credentials file is written to (defaults to ~/.config/hola); injectable for tests. */
    credsDir?: string;
    /** Release verifier (spec 013); defaults to the real offline Sigstore verifier. */
    verifyRelease?: ReleaseVerifier;
  }
): Promise<BootstrapResult | undefined> {
  const prompter = injected?.prompter ?? clackPrompter();
  // Share one authenticated SSH connection across all steps (#181), except when a
  // runner is injected (tests) or under --dry-run (no connection is ever made).
  const controlPath = injected?.runner || opts.dryRun ? null : sshControlPath();
  const runner =
    injected?.runner ?? (injected?.makeRunner ?? systemRunner)(controlPath ? sshMultiplexArgs(controlPath) : []);
  const out = (msg: string) => { if (!opts.json) console.log(msg); };

  const host = opts.host;
  const repo = opts.repo ?? DEFAULT_REPO;
  const ref = opts.ref ?? `cli-v${CLI_VERSION}`;
  const version = versionFromRef(ref);
  // The bundle extracts compose's contents directly into `dir` — no git checkout,
  // so there's no packages/compose nesting on the host.
  const dir = opts.dir ?? DEFAULT_DIR;
  const composeDir = dir;
  const envPath = `${composeDir}/.env`;
  // Shell-quoted forms for remote commands; `dir`/`envPath` stay plain for messages.
  const qdir = shq(dir);
  const qEnvPath = `${qdir}/.env`;
  const tarballUrl = opts.tarballUrl ?? `${releaseBase(repo)}/releases/download/${ref}/hola-compose-${version}.tar.gz`;
  const steps: string[] = [];

  try {
    if (!host) throw new BootstrapAbort('--host user@vm is required.');

    // Verify the release's signed SHA256SUMS locally before asking anything or
    // touching the host (spec 013); the archive hash is pinned into the fetch.
    const verifyRelease = defaultReleaseVerifier(injected?.verifyRelease);
    const archiveSha256 = verifyRelease
      ? await verifyComposeArchive({
          verifyRelease,
          version,
          ref,
          repoBase: releaseBase(repo),
          what: `bootstrap of ${ref}`,
          allowUnverified: opts.allowUnverified === true,
          dryRun: opts.dryRun,
          out,
        })
      : undefined;

    // 1) Config → rendered .env: an explicit --env-file, else a detected
    //    init-produced .env we offer to reuse, else the wizard. Detection only
    //    runs interactively (skipped under --json, which is for scripted use).
    let rendered: string;
    let config: ConfigMap;
    let reuse: string | null = opts.envFile ? path.resolve(process.cwd(), opts.envFile) : null;
    if (!reuse && !opts.json) {
      const found = await (injected?.findEnvFile ?? defaultFindEnvFile)();
      if (found) {
        const existing = parseEnv(await fs.readFile(found, 'utf8').catch(() => ''));
        // Only offer reuse when the file is actually a Hola config; a foreign
        // `.env` that merely happens to sit here is silently ignored so the
        // wizard runs, rather than being shipped to the host as our config (#345).
        if (looksLikeHolaConfig(existing)) {
          // Show WHAT the file would deploy (a stale leftover is easy to ship blind),
          // and default to NO so reuse is a deliberate choice, not an Enter-through.
          const summary = [
            existing.HOLA_BASE_DOMAIN ? `domain ${existing.HOLA_BASE_DOMAIN}` : existing.HOLA_DOMAIN ? `dashboard ${existing.HOLA_DOMAIN}` : null,
            existing.HOLA_ADMIN_EMAIL ? `admin ${existing.HOLA_ADMIN_EMAIL}` : null,
          ].filter(Boolean).join(' · ');
          out(`Found an existing config: ${found}`);
          if (summary) out(`  it would deploy: ${colors.bold(summary)}`);
          const ans = await prompter.prompt({
            key: '_use_env',
            type: 'confirm',
            message: 'Reuse it and skip the setup questions?',
            default: 'false',
          });
          if (ans === 'true') reuse = found;
          else out('  Starting fresh — answering the questions below.');
        }
      }
    }
    if (reuse) {
      rendered = await fs.readFile(reuse, 'utf8');
      config = parseEnv(rendered);
      out(`Using ${reuse}`);
    } else {
      out('Hola setup — answer a few questions, then I will install on the host.\n');
      const wiz = await runWizard({ prompter, skipChecks: opts.skipChecks, checks: injected?.checks });
      config = wiz.config;
      rendered = renderEnv(config, schemaTemplate());
    }
    const keyList = Object.keys(config);

    // Helper: run a remote step (or describe it under --dry-run).
    const ssh = async (title: string, cmd: string, o?: { input?: string; stream?: boolean }) => {
      steps.push(title);
      if (opts.dryRun) {
        out(`# ${title}`);
        out(`  ssh ${host} ${o?.input != null ? '(stdin: .env redacted) ' : ''}${cmd}`);
        return { code: 0, stdout: '', stderr: '' };
      }
      out(colors.dim(`==> ${title}`));
      const r = await runner.ssh(host, cmd, {
        input: o?.input,
        stream: o?.stream ? (l) => out(`  ${l}`) : undefined,
      });
      return r;
    };

    // 2) Preflight (single remote probe → key=value lines). The host pulls
    //    prebuilt images, so it needs docker + compose + curl/tar — but not git.
    //    The probe also reports whether the host already looks bootstrapped (an
    //    existing `.env` or leftover Hola volumes) so the guard below can refuse a
    //    clobbering re-run — see #351.
    const probe =
      'for c in docker curl tar; do command -v "$c" >/dev/null 2>&1 && echo "$c=ok" || echo "$c=missing"; done; ' +
      'docker compose version >/dev/null 2>&1 && echo compose=ok || echo compose=missing; ' +
      'docker ps >/dev/null 2>&1 && echo dockerperm=ok || echo dockerperm=fail; ' +
      `[ -f ${qEnvPath} ] && echo existing_env=present || echo existing_env=absent; ` +
      "docker volume ls -q 2>/dev/null | grep -qE '^hola(_|-)' && echo existing_vol=present || echo existing_vol=absent; " +
      // Host requirements (spec 016): memory, disk, arch, OS, ports 80/443.
      hostRequirementsProbe(qdir, Object.values(publishedPorts(config)));
    if (opts.dryRun) {
      await ssh('Preflight host', probe);
      // Can't probe under --dry-run, so surface the reset step only when the
      // operator explicitly asked to reinstall (the guard would otherwise abort).
      if (opts.reinstall) {
        await ssh(
          'Reset existing install (down -v, remove Hola volumes)',
          `[ -d ${qdir} ] && (cd ${qdir} && docker compose down -v --remove-orphans) 2>/dev/null || true; ` +
            "docker volume ls -q 2>/dev/null | grep -E '^hola(_|-)' | xargs -r docker volume rm -f 2>/dev/null || true",
        );
      }
    } else {
      const r = await ssh('Preflight host', probe);
      if (r.code !== 0) throw new BootstrapAbort(remoteFailureMessage(host, 'Preflight host', r));
      const p = parsePreflight(r.stdout);
      assertPreflight(p);
      out('  host OK (docker, compose, curl/tar, permissions)');

      // 2a) Fresh-install guard (#351). `bootstrap` writes a brand-new `.env`, so
      //     re-running it against an existing install rotates install.sh's
      //     host-generated AUTHENTIK_* secrets while the persistent volumes keep
      //     the originals — Authentik can no longer reach its DB and SSO bricks.
      //     Route re-runs to `hola update` (config-preserving); `--reinstall` is
      //     the deliberate wipe path, which resets the stateful volumes so the
      //     regenerated secrets and the volumes move together.
      const existing = p.existing_env === 'present' || p.existing_vol === 'present';
      if (existing && !opts.reinstall) {
        const where =
          p.existing_env === 'present' ? `${envPath} exists` : 'Hola volumes are present';
        const dirFlag = dir === DEFAULT_DIR ? '' : ` --dir ${dir}`;
        throw new BootstrapAbort(
          `This host already has a Hola install at ${dir} (${where}).\n` +
            `bootstrap is for a fresh install — re-running it would rotate the SSO secrets and brick Authentik.\n\n` +
            `To upgrade or change config (preserves your .env, data, and SSO):\n` +
            `  hola update --host ${host}${dirFlag}\n\n` +
            `To wipe this install and start over (DELETES all volumes and data):\n` +
            `  hola bootstrap --host ${host}${dirFlag} --reinstall`,
        );
      }

      // 2b) Host requirements (spec 016, US1): memory, disk, architecture and
      //     ports, each with the action to take. Any `fail` stops here — before
      //     the reset below or any write to the host.
      const requirements = evaluateHostPreflight(p, {
        authMode: config.HOLA_AUTH_MODE === 'authentik' ? 'sso' : 'none',
        freshInstall: !existing,
        dir,
        ports: publishedPorts(config),
      });
      const problems = formatCheckProblems(requirements);
      if (problems.length) out(problems.join('\n'));
      if (requirements.some((c) => c.status === 'fail')) {
        throw new BootstrapAbort(
          `The host does not meet Hola's requirements (nothing was changed on ${host}):\n` +
            formatCheckProblems(requirements.filter((c) => c.status === 'fail')).join('\n') +
            `\n\nFix the items above, then re-run bootstrap. Requirements: docs/GETTING_STARTED.md`,
        );
      }
      if (existing && opts.reinstall) {
        // Reset the stateful volumes BEFORE the new .env is written, using the
        // OLD .env/compose still on disk so the running stack (incl. the Authentik
        // profile) is torn down cleanly. The named-volume sweep catches anything
        // `compose down` missed. The install dir and the ACME cert store are kept,
        // so the reinstall reuses the existing wildcard cert (no LE rate-limit hit).
        const reset = await ssh(
          'Reset existing install (down -v, remove Hola volumes)',
          `[ -d ${qdir} ] && (cd ${qdir} && docker compose down -v --remove-orphans) 2>/dev/null || true; ` +
            "docker volume ls -q 2>/dev/null | grep -E '^hola(_|-)' | xargs -r docker volume rm -f 2>/dev/null || true",
          { stream: true },
        );
        if (reset.code !== 0) throw new BootstrapAbort(`Resetting the existing install failed (exit ${reset.code}).`);
        out('  existing volumes reset — reinstalling from scratch');
      }
    }

    // 3) Download + extract the version-pinned compose bundle (no git, no source
    //    build on the host — the images are prebuilt and pulled at `up` time).
    //    The default dir (/opt/hola) lives under a root-owned parent, so create
    //    it with sudo + chown to this user when the parent isn't writable; an
    //    unprivileged dir (e.g. ~/hola) skips sudo entirely. Exit 13 = needs a
    //    one-time manual pre-create (no write access and no passwordless sudo).
    const fetchStack =
      `set -e; ` +
      `if [ ! -d ${qdir} ]; then ` +
      `  parent=$(dirname ${qdir}); ` +
      `  if [ -w "$parent" ]; then mkdir -p ${qdir}; ` +
      `  elif sudo -n true 2>/dev/null; then sudo mkdir -p ${qdir} && sudo chown "$(id -u):$(id -g)" ${qdir}; ` +
      `  else exit 13; fi; ` +
      `fi; ` +
      // Download to a temp file, then extract without restoring owners (see lib/bundle-fetch.ts, #599).
      buildFetchBundleCommand(tarballUrl, dir, archiveSha256);
    const fetchRes = await ssh(`Download Hola ${version} stack into ${composeDir}`, fetchStack, { stream: true });
    if (!opts.dryRun && fetchRes.code === 13) {
      throw new BootstrapAbort(
        `Cannot create ${dir}: no write access to its parent and no passwordless sudo.\n` +
          `Pre-create it once, then re-run bootstrap:\n` +
          `  ssh ${host} 'sudo mkdir -p ${dir} && sudo chown $(id -u):$(id -g) ${dir}'`,
      );
    }
    if (!opts.dryRun && fetchRes.code !== 0) {
      const kind = classifyFetch(fetchRes.code);
      throw new BootstrapAbort(
        kind === 'connection'
          ? `Could not connect to ${host} (ssh exit 255).`
          : fetchFailureMessage(kind === 'ok' ? 'unknown' : kind, {
              host, dir, ref, url: tarballUrl, code: fetchRes.code, stderr: fetchRes.stderr,
            }),
      );
    }

    // 4) Write .env — streamed over stdin so values never appear in argv/ps/history.
    const writeRes = await ssh('Write .env (over stdin)', `cat > ${qEnvPath} && chmod 600 ${qEnvPath}`, { input: rendered });
    if (!opts.dryRun && writeRes.code !== 0) throw new BootstrapAbort(`Writing ${envPath} failed (exit ${writeRes.code}).`);

    // 5) Run the installer. HOLA_BOOTSTRAP=1 silences its credential hints (the
    //    CLI presents those itself in step 7) and its own `ps` dump (we render a
    //    clean table below). Interactively, a single spinner surfaces the latest
    //    compose line instead of scrolling dozens of "Container … Started" lines.
    steps.push('Run install.sh');
    const installCmd = `cd ${qdir} && HOLA_BOOTSTRAP=1 ./scripts/install.sh`;
    if (opts.dryRun) {
      out(`# Run install.sh`);
      out(`  ssh ${host} ${installCmd}`);
    } else {
      const spin = opts.json ? null : createSpinner('Installing — pulling images, starting services…');
      const installRes = await runner.ssh(host, installCmd, {
        stream: spin ? (l) => { const f = formatComposeLine(l); if (f) spin.update(f); } : undefined,
      });
      if (installRes.code !== 0) {
        spin?.fail('Install failed.');
        throw new BootstrapAbort(`install.sh failed (exit ${installRes.code}).`);
      }
      spin?.succeed(colors.green('Stack is up.'));

      // Render the running containers as a clean table (interactive runs only).
      if (!opts.json) {
        const ps = await runner.ssh(host, `cd ${qdir} && docker compose ps --format json 2>/dev/null`);
        const table = renderContainerTable(parseComposePs(ps.stdout));
        if (table) out(`\n${table}\n`);
      }
    }

    // 6) Best-effort verify (warn-only: DNS/cert may still be settling). See verify.ts
    //    for why it uses the public health route and tries a verified request first.
    if (!opts.dryRun && config.HOLA_DOMAIN) {
      const verify = await ssh(`Verify https://${config.HOLA_DOMAIN}`, buildVerifyCommand(config.HOLA_DOMAIN));
      out(verifyMessage(interpretVerify(verify.stdout)));
    }

    // 7) Credential handoff (interactive runs only — needs a TTY to prompt and to
    //    print secrets the operator reads once). install.sh stayed quiet (step 5).
    //    Shared with `hola credentials`, which is the way to retrieve these later.
    if (!opts.dryRun && !opts.json) {
      try {
        await handoffCredentials(config, {
          host,
          composeDir,
          runner,
          prompter,
          out,
          credsDir: injected?.credsDir ?? credentialsDir(),
        });
      } catch (err) {
        // The install itself succeeded; a stalled credential step says how to
        // resume instead of failing (or hanging) the whole bootstrap (#617).
        if (!(err instanceof StepTimeout)) throw err;
        out(`\n${colors.yellow('!')} ${err.message}`);
      }
    }

    const result: BootstrapResult = { host, dir, ref, steps };
    if (opts.json) {
      console.log(JSON.stringify({ host, dir, ref, steps, keys: opts.dryRun ? keyList : undefined }, null, 2));
    } else if (opts.dryRun) {
      out(`\nDry run — would write a .env with ${keyList.length} keys: ${redactKeyList(keyList)}`);
      out('No connection was made. Re-run without --dry-run to execute.');
    } else {
      out(`\n${colors.green('✔ Done.')} Hola is installed on ${colors.bold(host)}. Open ${colors.cyan(`https://${config.HOLA_DOMAIN ?? '<your HOLA_DOMAIN>'}`)}`);
    }
    return result;
  } catch (err) {
    if (
      err instanceof BootstrapAbort ||
      err instanceof WizardError ||
      err instanceof PromptCancelled ||
      err instanceof ReleaseVerificationError
    ) {
      console.error(err.message);
      process.exitCode = 1;
      return undefined;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`bootstrap failed: ${msg}`);
    if (/ENOENT|spawn ssh/i.test(msg)) console.error('Hint: the `ssh` client must be installed and on PATH.');
    process.exitCode = 1;
    return undefined;
  } finally {
    // Tear down the shared master connection so no control socket lingers past the
    // run (#181). Best-effort: a missing socket (nothing ever connected) just errors
    // harmlessly, and ControlPersist would expire it anyway.
    if (controlPath && host) {
      try {
        await runner.local('ssh', ['-O', 'exit', '-o', `ControlPath=${controlPath}`, host]);
      } catch {
        // ignore — leaving a persist-expiring socket is harmless
      }
    }
  }
}

function parsePreflight(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return out;
}

function assertPreflight(p: Record<string, string>): void {
  if (p.docker !== 'ok' || p.compose !== 'ok') {
    throw new BootstrapAbort(
      'Docker + the Compose v2 plugin are required on the host. Install with:\n' +
        '  curl -fsSL https://get.docker.com | sh\n' +
        'then re-run bootstrap.',
    );
  }
  if (p.dockerperm !== 'ok') {
    throw new BootstrapAbort(
      "This SSH user can't run docker. Add them to the docker group:\n" +
        '  sudo usermod -aG docker $USER   (then reconnect)\n' +
        'then re-run bootstrap.',
    );
  }
  if (p.curl !== 'ok' || p.tar !== 'ok') {
    throw new BootstrapAbort(
      'curl and tar are required on the host to download the compose bundle ' +
        '(e.g. `sudo apt-get install -y curl tar`), then re-run bootstrap.',
    );
  }
}

/** Show key names for dry-run, redacting secret values' keys to a count is unnecessary — keys aren't secret. */
function redactKeyList(keys: string[]): string {
  const secrets = secretKeys();
  return keys.map((k) => (secrets.has(k) ? `${k}(secret)` : k)).join(', ');
}
