/**
 * Platform stand-ins for the Docker-gated `*.it.ts` files that drive the REAL
 * deployment service (spec 012, ADR 0008).
 *
 * Under network isolation an app is never on the shared `hola` network: it is
 * routed because the platform attaches Traefik to the app's own default network
 * (FR-001, FR-002). Proving that needs a Traefik container to attach, so this
 * starts one (a sleeping `alpine`) on `hola` under a unique
 * name, and points the deployment service at it through the same
 * `HOLA_*_CONTAINER` settings production reads (`platformContainers`). The other
 * platform names are pointed at unique names too, so a run on a developer's host
 * never attaches or detaches that host's real platform containers.
 *
 * It also pins the isolation mode to the shipped default (`enforce`) and turns
 * the periodic reconcile off: a deployment service left over from an earlier
 * test would otherwise run a pass that detaches the stand-in from every app
 * network it does not know: the current test's.
 *
 * The caller owns the `hola` network: create it before `start`.
 */
import { exec } from 'child_process';
import { promisify } from 'util';

import { PROBE_IMAGE, lookup } from './network-probes';

const execAsync = promisify(exec);

/** The platform containers this helper renames, and the setting `platformContainers` reads for each. */
const ENV = {
  traefik: 'HOLA_TRAEFIK_CONTAINER',
  server: 'HOLA_SERVER_CONTAINER',
  ldap: 'HOLA_AUTHENTIK_LDAP_CONTAINER',
  identity: 'HOLA_AUTHENTIK_SERVER_CONTAINER',
  contracts: 'HOLA_CONTRACTS_CONTAINER',
} as const;
type Role = keyof typeof ENV;
const OTHER_ENV = ['HOLA_APP_NETWORK_ISOLATION', 'HOLA_PLATFORM_ATTACH_INTERVAL_MS'] as const;

async function docker(args: string): Promise<{ stdout: string; ok: boolean }> {
  try {
    const { stdout } = await execAsync(`docker ${args}`, { timeout: 120_000 });
    return { stdout, ok: true };
  } catch (error) {
    return { stdout: (error as { stdout?: string }).stdout ?? '', ok: false };
  }
}

export class PlatformStandIns {
  readonly containers: Record<Role, string>;
  private readonly saved = new Map<string, string | undefined>();

  constructor(prefix: string) {
    this.containers = {
      traefik: `${prefix}-traefik`,
      server: `${prefix}-hola-server`,
      ldap: `${prefix}-authentik-ldap`,
      identity: `${prefix}-authentik-server`,
      contracts: `${prefix}-hola-contracts`,
    };
  }

  /** Set the environment, then start the Traefik stand-in on `hola`. */
  async start(): Promise<void> {
    for (const key of [...Object.values(ENV), ...OTHER_ENV]) this.saved.set(key, process.env[key]);
    for (const [role, key] of Object.entries(ENV) as Array<[Role, string]>) process.env[key] = this.containers[role];
    delete process.env.HOLA_APP_NETWORK_ISOLATION;
    process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS = '0';
    const run = await docker(`run -d --name ${this.containers.traefik} --network hola ${PROBE_IMAGE} sleep 3600`);
    if (!run.ok) throw new Error(`could not start the Traefik stand-in ${this.containers.traefik}`);
  }

  /** Remove the stand-in and restore the environment. */
  async stop(): Promise<void> {
    await docker(`rm -f ${this.containers.traefik}`);
    for (const [key, value] of this.saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    this.saved.clear();
  }

  /**
   * Detach the stand-in from every app network. For a test's cleanup, which
   * removes an app's containers and networks directly instead of through the
   * deployment service (whose stop/delete detaches first): Docker refuses to
   * remove a network that still has an endpoint.
   */
  async detachFromApps(): Promise<void> {
    for (const network of await this.traefikNetworks()) {
      if (network !== 'hola') await docker(`network disconnect -f ${network} ${this.containers.traefik}`);
    }
  }

  /** The networks the Traefik stand-in is attached to, sorted. */
  async traefikNetworks(): Promise<string[]> {
    const r = await docker(`inspect -f '{{json .NetworkSettings.Networks}}' ${this.containers.traefik}`);
    if (!r.ok) throw new Error(`could not inspect the Traefik stand-in ${this.containers.traefik}`);
    return Object.keys(JSON.parse(r.stdout) as Record<string, unknown>).sort();
  }

  /** The addresses `name` resolves to from the Traefik stand-in's network namespace ([] when it does not). */
  traefikResolves(name: string): Promise<string[]> {
    return lookup(this.containers.traefik, name);
  }
}
