/**
 * The on-disk half of bind-source containment (`bind-source-disk-guard.ts`).
 *
 * Real temp directories and real symbolic links: the property under test is
 * what the filesystem says about a resolved bind source, so nothing here is
 * stubbed. The wiring into each start path is pinned in
 * `bind-source-disk-gate.test.ts`.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, mkdir, rm, symlink, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  unsafeBindSources,
  describeUnsafeBindSources,
  type BindSourceFsOps,
} from '../../services/core/bind-source-disk-guard';

function configOf(...sources: string[]) {
  return {
    services: {
      app: { volumes: sources.map((source, i) => ({ type: 'bind', source, target: `/t${i}` })) },
    },
  };
}

describe('unsafeBindSources', () => {
  let base: string;
  let appRoot: string;
  let outside: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'hola-bind-disk-'));
    appRoot = join(base, 'apps', 'dep_abc');
    outside = join(base, 'outside');
    await mkdir(appRoot, { recursive: true });
    await mkdir(outside, { recursive: true });
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test('ordinary directories inside the data root pass', async () => {
    await mkdir(join(appRoot, 'data', 'x'), { recursive: true });
    const config = configOf(`${appRoot}/data`, `${appRoot}/data/x`, appRoot);
    expect(await unsafeBindSources(config, { appRoot })).toEqual([]);
  });

  test('a regular file as a bind source passes', async () => {
    await writeFile(join(appRoot, 'config.yml'), 'a: 1\n');
    expect(await unsafeBindSources(configOf(`${appRoot}/config.yml`), { appRoot })).toEqual([]);
  });

  test('a source that does not exist yet passes, and so does one under a missing parent', async () => {
    const config = configOf(`${appRoot}/new`, `${appRoot}/missing/deeper/still`);
    expect(await unsafeBindSources(config, { appRoot })).toEqual([]);
  });

  test('a data root that does not exist yet passes', async () => {
    const missingRoot = join(base, 'apps', 'not-created');
    expect(await unsafeBindSources(configOf(`${missingRoot}/data`), { appRoot: missingRoot })).toEqual([]);
  });

  test('a symbolic link as the source itself is refused', async () => {
    await mkdir(join(appRoot, 'data'));
    await symlink(outside, join(appRoot, 'data', 'x'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/data/x`), { appRoot });
    expect(unsafe).toHaveLength(1);
    expect(unsafe[0]).toMatchObject({ service: 'app', source: `${appRoot}/data/x`, target: '/t0' });
    expect(unsafe[0].reason).toBe(`has a symbolic link at '${appRoot}/data/x'`);
  });

  test('a symbolic link in an intermediate component is refused', async () => {
    await mkdir(join(outside, 'inner'));
    await symlink(outside, join(appRoot, 'data'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/data/inner`), { appRoot });
    expect(unsafe.map((u) => u.reason)).toEqual([`has a symbolic link at '${appRoot}/data'`]);
  });

  test('a symbolic link pointing back inside the data root is still refused', async () => {
    await mkdir(join(appRoot, 'real'));
    await symlink(join(appRoot, 'real'), join(appRoot, 'alias'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/alias`), { appRoot });
    expect(unsafe).toHaveLength(1);
  });

  test('a dangling symbolic link is refused: Docker would create its target', async () => {
    await symlink(join(outside, 'nowhere'), join(appRoot, 'dangling'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/dangling`), { appRoot });
    expect(unsafe.map((u) => u.reason)).toEqual([`has a symbolic link at '${appRoot}/dangling'`]);
  });

  test('a real path outside the data root is refused even with no link on the walk', async () => {
    // A link-free walk that still lands outside, reported by `realpath`: this
    // is what any mechanism other than a symbolic link would look like.
    await mkdir(join(appRoot, 'data'));
    const ops: BindSourceFsOps = {
      lstat: (p) => import('node:fs/promises').then((fs) => fs.lstat(p)),
      realpath: async (p) => (p === `${appRoot}/data` ? outside : realpath(p)),
    };
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/data`), { appRoot, ops });
    expect(unsafe.map((u) => u.reason)).toEqual([`resolves on disk to '${outside}', outside the app data root`]);
  });

  test('the data root itself may be a link (an operator moving an app to another disk)', async () => {
    const disk = join(base, 'disk', 'dep_abc');
    await mkdir(join(disk, 'data'), { recursive: true });
    const linkedRoot = join(base, 'apps', 'dep_linked');
    await symlink(disk, linkedRoot);
    expect(await unsafeBindSources(configOf(`${linkedRoot}/data`), { appRoot: linkedRoot })).toEqual([]);

    await symlink(outside, join(disk, 'escape'));
    const unsafe = await unsafeBindSources(configOf(`${linkedRoot}/escape`), { appRoot: linkedRoot });
    expect(unsafe).toHaveLength(1);
  });

  test('sources outside the data root are left to the resolved-configuration guard', async () => {
    // The platform's granted mounts (the container-logs socket, the apps-data
    // root, the restore staging root) live outside every app's own root, and a
    // link there is the operator's business.
    const linkedGrant = join(base, 'linked-grant');
    await symlink(outside, linkedGrant);
    const config = configOf('/var/run/docker.sock', join(base, 'apps'), linkedGrant);
    expect(await unsafeBindSources(config, { appRoot })).toEqual([]);
  });

  test('a lexical escape from the root is not judged here', async () => {
    // `<root>/../outside` is outside by text; `uncontainedBindMounts` refuses it.
    expect(await unsafeBindSources(configOf(`${appRoot}/../../outside`), { appRoot })).toEqual([]);
  });

  test('nested sources are each walked', async () => {
    await mkdir(join(appRoot, 'd'));
    await symlink(outside, join(appRoot, 'd', 'x'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/d`, `${appRoot}/d/x`), { appRoot });
    expect(unsafe.map((u) => u.source)).toEqual([`${appRoot}/d/x`]);
  });

  test('a component that cannot be inspected fails closed', async () => {
    const ops: BindSourceFsOps = {
      lstat: async () => {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      },
      realpath: (p) => realpath(p),
    };
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/data`), { appRoot, ops });
    expect(unsafe.map((u) => u.reason)).toEqual([`could not be inspected at '${appRoot}/data' (EACCES)`]);
  });

  test('a data root whose real path cannot be read fails closed for every source inside it', async () => {
    const ops: BindSourceFsOps = {
      lstat: (p) => import('node:fs/promises').then((fs) => fs.lstat(p)),
      realpath: async () => {
        throw Object.assign(new Error('io'), { code: 'EIO' });
      },
    };
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/a`, `${appRoot}/b`, '/srv/elsewhere'), {
      appRoot,
      ops,
    });
    expect(unsafe.map((u) => u.source)).toEqual([`${appRoot}/a`, `${appRoot}/b`]);
  });

  test('named volumes and short-syntax relative entries carry nothing to walk', async () => {
    const config = {
      services: {
        app: { volumes: [{ type: 'volume', source: 'named', target: '/v' }, 'named:/cache'] },
      },
    };
    expect(await unsafeBindSources(config, { appRoot })).toEqual([]);
  });

  test('describeUnsafeBindSources names the service, both paths and the reason', async () => {
    await symlink(outside, join(appRoot, 'data'));
    const unsafe = await unsafeBindSources(configOf(`${appRoot}/data`), { appRoot });
    expect(describeUnsafeBindSources(unsafe)).toBe(
      `app: '${appRoot}/data' → '/t0' has a symbolic link at '${appRoot}/data'`,
    );
  });
});
