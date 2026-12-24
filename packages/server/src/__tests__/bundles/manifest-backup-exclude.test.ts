/**
 * #705: the manifest's optional `backupExclude` list — literal, data-root-relative
 * paths `backup@1` leaves out. The coercer (server, with a logger) and the pure
 * reader (`backupExcludePaths`, shared) accept exactly the same entries; anything
 * that could name the data root, climb out of it, act as a pattern, or reach the
 * install markers is dropped.
 */
import { describe, expect, test } from 'bun:test';

import { BACKUP_EXCLUDE_MAX_PATHS, backupExcludePaths, isBackupExcludePath } from '@hola/shared/contracts';

import { coerceManifestBackupExclude } from '../../services/core/manifest-backup';
import type { LogContext, Logger } from '../../lib/logger';

function makeSpyLogger(): { logger: Logger; warnings: Array<{ message: string; context?: LogContext }> } {
  const warnings: Array<{ message: string; context?: LogContext }> = [];
  const logger: Logger = {
    debug: () => {},
    info: () => {},
    warn: (message, context) => warnings.push({ message, context }),
    error: () => {},
    child: () => logger,
  };
  return { logger, warnings };
}

const VALID = [
  'cache',
  'config/transcodes',
  '.cache',
  'data/metadata/cache',
  'models/ollama',
  'a..b',
  '.holax',
  '.HOLAx',
  'x/.hola',
  'x/.HOLA',
];
const INVALID: unknown[] = [
  '',
  '.',
  '..',
  './cache',
  'cache/.',
  'cache/../../etc',
  '../other-app',
  '/etc',
  '/srv/hola/apps/x',
  'cache/',
  'cache//x',
  '.hola',
  '.hola/instance.json',
  '.HOLA/x',
  '.Hola',
  '.hOlA/instance.json',
  'cache *',
  'cache/*',
  '**',
  'c?che',
  '[abc]',
  'a\\b',
  'with space',
  'tab\there',
  'nul\0byte',
  '~/x',
  'a'.repeat(257),
  42,
  null,
  ['cache'],
  { path: 'cache' },
];

describe('isBackupExcludePath', () => {
  test('accepts literal relative paths', () => {
    for (const v of VALID) expect([v, isBackupExcludePath(v)]).toEqual([v, true]);
  });
  test('refuses the root, traversal, absolute paths, patterns, whitespace and the markers dir', () => {
    for (const v of INVALID) expect([v, isBackupExcludePath(v)]).toEqual([v, false]);
  });
});

describe('coerceManifestBackupExclude', () => {
  test('absent stays absent, silently', () => {
    const { logger, warnings } = makeSpyLogger();
    expect(coerceManifestBackupExclude(undefined, logger)).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  test('a non-array is dropped whole with a warning', () => {
    for (const v of ['cache', { cache: true }, 1, null]) {
      const { logger, warnings } = makeSpyLogger();
      expect(coerceManifestBackupExclude(v, logger)).toBeUndefined();
      expect(warnings).toHaveLength(1);
    }
  });

  test('keeps valid entries in order and drops each invalid one with a warning', () => {
    const { logger, warnings } = makeSpyLogger();
    expect(coerceManifestBackupExclude(['cache', '../escape', 'models', '/abs', 'cache', '.hola'], logger)).toEqual([
      'cache',
      'models',
    ]);
    expect(warnings.map((w) => w.message)).toEqual([
      'Dropping backupExclude entry: not a literal data-root-relative path',
      'Dropping backupExclude entry: not a literal data-root-relative path',
      'Dropping backupExclude entry: duplicate',
      'Dropping backupExclude entry: not a literal data-root-relative path',
    ]);
  });

  test('nothing valid → undefined; no trimming or normalising', () => {
    expect(coerceManifestBackupExclude([' cache', 'cache/', './cache'])).toBeUndefined();
    expect(coerceManifestBackupExclude([])).toBeUndefined();
  });

  test(`keeps at most ${BACKUP_EXCLUDE_MAX_PATHS} entries`, () => {
    const many = Array.from({ length: BACKUP_EXCLUDE_MAX_PATHS + 3 }, (_, i) => `cache${i}`);
    const { logger, warnings } = makeSpyLogger();
    expect(coerceManifestBackupExclude(many, logger)).toEqual(many.slice(0, BACKUP_EXCLUDE_MAX_PATHS));
    expect(warnings).toHaveLength(3);
  });

  test('the coercer and the stored-value reader agree', () => {
    const raw = [...VALID, ...INVALID, 'cache'];
    expect(backupExcludePaths(raw)).toEqual(coerceManifestBackupExclude(raw) ?? []);
    expect(backupExcludePaths(undefined)).toEqual([]);
    expect(backupExcludePaths('cache')).toEqual([]);
  });
});
