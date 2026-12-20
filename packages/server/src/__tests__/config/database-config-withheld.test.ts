/**
 * `RealDatabaseConfigService.updateSystemSettings` is a full replace of
 * `systemEnv`, like `RealConfigService`'s. A client saving the settings form it
 * was shown sends a withheld secret back as `value: ''` + `valueRedacted`
 * (F03); the save must keep the stored secret rather than blank it (#671).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { redactSecretEnvValues, type AppEnvVar } from '@hola/shared';
import { RealDatabaseConfigService } from '../../services/core/database-config';
import { RealDatabaseService } from '../../services/core/database';
import { RealStorageService } from '../../services/core/storage';

const SECRET = 'smtp-password-kept-across-save';

describe('RealDatabaseConfigService.updateSystemSettings (#671)', () => {
  let dataRoot: string;
  let service: RealDatabaseConfigService;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-dbcfg-'));
    service = new RealDatabaseConfigService(new RealDatabaseService(new RealStorageService({ holaDir: dataRoot })));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  const rows: AppEnvVar[] = [
    { key: 'SMTP_HOST', value: 'mail', isSecret: false },
    { key: 'SMTP_PASSWORD', value: SECRET, isSecret: true },
  ];

  test('a withheld secret sent back from a redacted form keeps its stored value', async () => {
    await service.updateSystemSettings({ systemEnv: rows });
    const redacted = redactSecretEnvValues(rows).map((r) => (r.key === 'SMTP_HOST' ? { ...r, value: 'mail2' } : r));
    const saved = await service.updateSystemSettings({ systemEnv: redacted });

    expect(saved.systemEnv?.find((r) => r.key === 'SMTP_PASSWORD')?.value).toBe(SECRET);
    expect(saved.systemEnv?.find((r) => r.key === 'SMTP_HOST')?.value).toBe('mail2');
    expect(saved.systemEnv?.some((r) => r.valueRedacted)).toBe(false);
    const reread = await service.getSystemSettings();
    expect(reread.systemEnv?.find((r) => r.key === 'SMTP_PASSWORD')?.value).toBe(SECRET);
  });

  test('a secret sent with a new value replaces the stored one', async () => {
    await service.updateSystemSettings({ systemEnv: rows });
    const saved = await service.updateSystemSettings({
      systemEnv: rows.map((r) => (r.key === 'SMTP_PASSWORD' ? { ...r, value: 'rotated' } : r)),
    });
    expect(saved.systemEnv?.find((r) => r.key === 'SMTP_PASSWORD')?.value).toBe('rotated');
  });
});
