/**
 * The Docker operations the MCP gateway service needs (spec 002, slice 03, D03-3, D03-10):
 * `runEphemeral` (the `--validate-only` run), `networkSubnets`, `stopContainer`,
 * `startContainer`. Real is driven through a fake `docker` on PATH that records its argv, so
 * the exact argument list is observed; the Mock is exercised for the same contract.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MockDockerService, RealDockerService, type RunEphemeralOptions } from '../../services/core/docker';

let dir: string;
let oldPath: string | undefined;

/** A fake `docker`: records argv one per line, answers per `FAKE_MODE`. */
function installFakeDocker(script: string): void {
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, 'argv')}"\n${script}\n`);
  chmodSync(join(dir, 'docker'), 0o755);
}
const argv = () => readFileSync(join(dir, 'argv'), 'utf8').trimEnd().split('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcp-docker-ops-'));
  oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
});
afterEach(() => {
  process.env.PATH = oldPath;
  rmSync(dir, { recursive: true, force: true });
});

const OPTIONS: RunEphemeralOptions = {
  image: 'ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:' + 'a'.repeat(64),
  user: '65532:65532',
  groupAdd: [64990],
  readOnlyVolumes: [
    { volume: 'hola-mcp-gateway', target: '/etc/agentgateway' },
    { volume: 'hola-mcp-secrets', target: '/run/secrets/hola-mcp' },
  ],
  args: ['-f', '/etc/agentgateway/.candidate-7.yaml', '--validate-only'],
};

describe('RealDockerService.runEphemeral', () => {
  test('builds exactly the validate-only argument list of D03-3', async () => {
    installFakeDocker('echo "Configuration is valid!"');
    const r = await new RealDockerService().runEphemeral(OPTIONS);
    expect(r).toEqual({ exitCode: 0, lastLine: 'Configuration is valid!' });
    expect(argv()).toEqual([
      'run', '--rm', '--network', 'none', '--user', '65532:65532', '--group-add', '64990', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      '-v', 'hola-mcp-gateway:/etc/agentgateway:ro', '-v', 'hola-mcp-secrets:/run/secrets/hola-mcp:ro',
      OPTIONS.image, '-f', '/etc/agentgateway/.candidate-7.yaml', '--validate-only',
    ]);
  });

  test('returns the exit code and the last stderr line of a failing run', async () => {
    installFakeDocker('echo "noise" >&2; echo "Error: bad route name" >&2; exit 1');
    const r = await new RealDockerService().runEphemeral(OPTIONS);
    expect(r.exitCode).toBe(1);
    expect(r.lastLine).toBe('Error: bad route name');
  });

  test('a docker that cannot be started is a failure, never a pass', async () => {
    process.env.PATH = dir; // no docker at all
    const r = await new RealDockerService().runEphemeral(OPTIONS);
    expect(r.exitCode).not.toBe(0);
  });

  test('refuses a volume or image argument that could smuggle a flag', async () => {
    installFakeDocker('exit 0');
    await expect(new RealDockerService().runEphemeral({ ...OPTIONS, readOnlyVolumes: [{ volume: '--privileged', target: '/x' }] })).rejects.toThrow(/volume/);
    await expect(new RealDockerService().runEphemeral({ ...OPTIONS, image: '--privileged' })).rejects.toThrow(/image/);
  });
});

describe('RealDockerService.networkSubnets', () => {
  test('returns only the IPv4 IPAM subnets', async () => {
    installFakeDocker(`echo '[{"Subnet":"172.18.0.0/16","Gateway":"172.18.0.1"},{"Subnet":"fd00:1::/64"},{"Subnet":"10.9.0.0/24"}]'`);
    expect(await new RealDockerService().networkSubnets('hola')).toEqual(['10.9.0.0/24', '172.18.0.0/16']);
    expect(argv()).toEqual(['network', 'inspect', '--format', '{{json .IPAM.Config}}', 'hola']);
  });

  test('fails on an unknown network and on unparseable output', async () => {
    installFakeDocker('echo "Error: No such network: hola" >&2; exit 1');
    await expect(new RealDockerService().networkSubnets('hola')).rejects.toThrow();
    installFakeDocker('echo "not json"');
    await expect(new RealDockerService().networkSubnets('hola')).rejects.toThrow();
  });

  test('an empty IPAM list is an empty answer, which callers treat as no render', async () => {
    installFakeDocker('echo "null"');
    expect(await new RealDockerService().networkSubnets('hola')).toEqual([]);
  });
});

describe('RealDockerService.stopContainer / startContainer', () => {
  test('stop and start call docker with the container name and report success', async () => {
    installFakeDocker('exit 0');
    const svc = new RealDockerService();
    expect((await svc.stopContainer('hola-mcp-gateway')).success).toBe(true);
    expect(argv()).toEqual(['stop', '--time', '5', 'hola-mcp-gateway']);
    expect((await svc.startContainer('hola-mcp-gateway')).success).toBe(true);
    expect(argv()).toEqual(['start', 'hola-mcp-gateway']);
  });

  test('a docker failure is reported, never thrown, and an absent container is not success for start', async () => {
    installFakeDocker('echo "Error response from daemon: No such container: x" >&2; exit 1');
    const svc = new RealDockerService();
    expect((await svc.startContainer('x')).success).toBe(false);
    // Stopping a container that does not exist leaves nothing running: success.
    expect((await svc.stopContainer('x')).success).toBe(true);
  });
});

describe('RealDockerService.containerRunState', () => {
  test('reads State.Running through docker inspect and maps it to running or stopped', async () => {
    installFakeDocker('echo true');
    const svc = new RealDockerService();
    expect(await svc.containerRunState('hola-mcp-gateway')).toBe('running');
    expect(argv()).toEqual(['inspect', '--type', 'container', '--format', '{{.State.Running}}', 'hola-mcp-gateway']);
    installFakeDocker('echo false');
    expect(await svc.containerRunState('hola-mcp-gateway')).toBe('stopped');
  });

  test('an absent container is absent, and a docker that cannot answer throws: unknown is not absent', async () => {
    installFakeDocker('echo "Error: No such container: x" >&2; exit 1');
    const svc = new RealDockerService();
    expect(await svc.containerRunState('x')).toBe('absent');
    installFakeDocker('echo "Cannot connect to the Docker daemon" >&2; exit 1');
    await expect(svc.containerRunState('x')).rejects.toThrow();
  });
});

describe('MockDockerService', () => {
  test('containerRunState follows stop and start', async () => {
    const mock = new MockDockerService();
    expect(await mock.containerRunState('hola-mcp-gateway')).toBe('running');
    await mock.stopContainer('hola-mcp-gateway');
    expect(await mock.containerRunState('hola-mcp-gateway')).toBe('stopped');
    await mock.startContainer('hola-mcp-gateway');
    expect(await mock.containerRunState('hola-mcp-gateway')).toBe('running');
  });

  test('runEphemeral records its options and answers what the test set', async () => {
    const mock = new MockDockerService();
    expect(await mock.runEphemeral(OPTIONS)).toEqual({ exitCode: 0, lastLine: 'Configuration is valid!' });
    mock.ephemeralResult = { exitCode: 1, lastLine: 'Error: nope' };
    expect((await mock.runEphemeral(OPTIONS)).exitCode).toBe(1);
    expect(mock.ephemeralRuns).toHaveLength(2);
    expect(mock.ephemeralRuns[0]!.groupAdd).toEqual([64990]);
  });

  test('networkSubnets reads the network record and fails on an unknown network', async () => {
    const mock = new MockDockerService();
    mock.networkSubnetList.set('hola', ['172.18.0.0/16']);
    expect(await mock.networkSubnets('hola')).toEqual(['172.18.0.0/16']);
    await expect(mock.networkSubnets('nope')).rejects.toThrow();
  });

  test('stop and start flip a container between running and stopped, and record the calls', async () => {
    const mock = new MockDockerService();
    mock.containerAttachments.set('hola-mcp-gateway', new Set(['hola']));
    expect((await mock.stopContainer('hola-mcp-gateway')).success).toBe(true);
    expect(mock.stoppedContainers.has('hola-mcp-gateway')).toBe(true);
    expect((await mock.startContainer('hola-mcp-gateway')).success).toBe(true);
    expect(mock.stoppedContainers.has('hola-mcp-gateway')).toBe(false);
    expect(mock.containerOps).toEqual([{ op: 'stop', container: 'hola-mcp-gateway' }, { op: 'start', container: 'hola-mcp-gateway' }]);
  });
});
