/** `readMcpEndpointAddress` over the Mock Docker (spec 002, slice 02, D02-7; T039). */
import { describe, test, expect } from 'bun:test';

import { MockDockerService } from '../../services/core/docker';
import { readMcpEndpointAddress } from '../../services/core/mcp-identity';

const ID = 'notes-3f9a2c7b';
const at = { network: `app-${ID}`, project: `hola-${ID}`, deploymentId: ID, service: 'api' };
const member = (over: Record<string, unknown> = {}) => ({
  id: 'c0ffee000001aa', name: `hola-${ID}-api-1`, project: `hola-${ID}`, service: 'api', state: 'running', ipv4Address: '172.30.0.10', deploymentLabel: ID, ...over,
});
function docker(members: Array<ReturnType<typeof member>>) {
  const d = new MockDockerService();
  d.existingNetworks.set(at.network, members);
  return d;
}

describe('readMcpEndpointAddress', () => {
  test('exactly one running container with an IPv4 address yields that address', async () => {
    expect(await readMcpEndpointAddress(docker([member()]), at)).toEqual({ ok: true, ip: '172.30.0.10' });
  });
  test('no running container: not-running (stopped, absent, or another service)', async () => {
    expect(await readMcpEndpointAddress(docker([]), at)).toEqual({ ok: false, reason: 'not-running' });
    expect(await readMcpEndpointAddress(docker([member({ state: 'exited' })]), at)).toEqual({ ok: false, reason: 'not-running' });
    expect(await readMcpEndpointAddress(docker([member({ service: 'other' })]), at)).toEqual({ ok: false, reason: 'not-running' });
  });
  test('a container of another project or another deployment is ignored, never counted or addressed', async () => {
    const d = docker([member({ project: 'hola-evil' }), member({ id: 'c0ffee000009ff', deploymentLabel: 'other-0a1b2c3d' })]);
    expect(await readMcpEndpointAddress(d, at)).toEqual({ ok: false, reason: 'not-running' });
  });
  test('two running replicas: multi-replica, no address picked', async () => {
    const d = docker([member(), member({ id: 'c0ffee000002bb', name: `hola-${ID}-api-2`, ipv4Address: '172.30.0.11' })]);
    expect(await readMcpEndpointAddress(d, at)).toEqual({ ok: false, reason: 'multi-replica' });
  });
  test('an address that is empty or not a plain IPv4 is unreadable', async () => {
    for (const ip of ['', 'fd00::5', '172.30.0', '172.30.0.10/16', '999.1.1.1 ']) {
      expect(await readMcpEndpointAddress(docker([member({ ipv4Address: ip })]), at)).toEqual({ ok: false, reason: 'unreadable' });
    }
  });
  test('a daemon that cannot be asked fails closed: unreadable, never empty', async () => {
    const d = docker([member()]);
    d.failEndpointInspect = true;
    expect(await readMcpEndpointAddress(d, at)).toEqual({ ok: false, reason: 'unreadable' });
  });
  test('a recreated container is read afresh: the new address, not a cached one', async () => {
    const d = docker([member()]);
    expect(await readMcpEndpointAddress(d, at)).toEqual({ ok: true, ip: '172.30.0.10' });
    d.existingNetworks.set(at.network, [member({ id: 'c0ffee00000abc', ipv4Address: '172.30.0.44' })]);
    expect(await readMcpEndpointAddress(d, at)).toEqual({ ok: true, ip: '172.30.0.44' });
  });
});
