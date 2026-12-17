/**
 * `NetworkEndpoint.ipv4Address` / `deploymentLabel` (spec 002 slice 02, T009;
 * data-model.md §8): the two fields `readMcpEndpointAddress` needs. An endpoint
 * with no IPv4 address yields an empty string, never a guessed value.
 */
import { describe, test, expect } from 'bun:test';

import { endpointFromInspect, MockDockerService } from '../../services/core/docker';

const inspected = {
  Id: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  Name: '/hola-x-api-1',
  State: { Status: 'running' },
  Config: {
    Hostname: 'abcdef012345',
    Labels: { 'com.docker.compose.project': 'hola-x', 'com.docker.compose.service': 'api', 'sh.hola.deployment': 'x-12345678' },
  },
  NetworkSettings: {
    Networks: {
      'app-x': { Aliases: ['api'], DNSNames: ['api'], IPAddress: '172.20.0.5', GlobalIPv6Address: 'fd00::5' },
      other: { Aliases: [], DNSNames: [], IPAddress: '10.9.9.9' },
    },
  },
};

describe('endpointFromInspect: address and deployment label', () => {
  test('reads the IPv4 address of the REQUESTED network and the deployment label', () => {
    expect(endpointFromInspect(inspected, 'app-x')).toMatchObject({ ipv4Address: '172.20.0.5', deploymentLabel: 'x-12345678' });
    expect(endpointFromInspect(inspected, 'other')).toMatchObject({ ipv4Address: '10.9.9.9' });
  });

  test('no IPv4 address, not on the network, or no label yields an empty string', () => {
    const v6only = { ...inspected, NetworkSettings: { Networks: { 'app-x': { Aliases: ['api'], DNSNames: ['api'], IPAddress: '', GlobalIPv6Address: 'fd00::5' } } } };
    expect(endpointFromInspect(v6only, 'app-x')?.ipv4Address).toBe('');
    expect(endpointFromInspect(inspected, 'missing')?.ipv4Address).toBe('');
    expect(endpointFromInspect({ ...inspected, Config: { Hostname: 'h' } }, 'app-x')?.deploymentLabel).toBe('');
    expect(endpointFromInspect({ ...inspected, NetworkSettings: { Networks: { 'app-x': { IPAddress: 42 } } } }, 'app-x')?.ipv4Address).toBe('');
  });
});

describe('MockDockerService.networkEndpoints: address and deployment label', () => {
  const base = { id: 'abcdef0123456789', name: 'hola-x-api-1', project: 'hola-x', service: 'api', state: 'running' };

  test('carries what the entry sets', async () => {
    const docker = new MockDockerService();
    docker.existingNetworks.set('app-x', [{ ...base, ipv4Address: '172.20.0.5', deploymentLabel: 'x-12345678' }]);
    expect(await docker.networkEndpoints('app-x')).toEqual([expect.objectContaining({ ipv4Address: '172.20.0.5', deploymentLabel: 'x-12345678' })]);
  });

  test('an entry that sets no address has none: the mock never invents one', async () => {
    const docker = new MockDockerService();
    docker.existingNetworks.set('app-x', [base]);
    expect(await docker.networkEndpoints('app-x')).toEqual([expect.objectContaining({ ipv4Address: '', deploymentLabel: '' })]);
  });
});
