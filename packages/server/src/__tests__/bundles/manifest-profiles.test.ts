/**
 * coerceManifestProfiles — narrow-shape coercion of the bundle manifest's
 * optional `profiles` block (#162). Mirrors the manifest-upgrade coercion tests:
 * malformed/unknown entries are dropped, keys are grammar-checked, duplicates
 * collapse, and an empty result degrades to undefined (the app has no profiles).
 */
import { describe, test, expect } from 'bun:test';

import {
  coerceManifestProfiles,
  ManifestProfilesError,
  profileEnvName,
  profileEnvironment,
} from '../../services/core/manifest-profiles';

describe('coerceManifestProfiles', () => {
  test('returns undefined for non-arrays', () => {
    expect(coerceManifestProfiles(undefined)).toBeUndefined();
    expect(coerceManifestProfiles(null)).toBeUndefined();
    expect(coerceManifestProfiles({ key: 'x' })).toBeUndefined();
    expect(coerceManifestProfiles('elasticsearch')).toBeUndefined();
  });

  test('returns undefined when no entry survives coercion', () => {
    expect(coerceManifestProfiles([])).toBeUndefined();
    // missing/blank key, non-object entries, and invalid key grammar are all dropped.
    expect(coerceManifestProfiles([{ label: 'no key' }, 'x', 42, null])).toBeUndefined();
    expect(coerceManifestProfiles([{ key: '   ' }, { key: '-bad' }, { key: 'has space' }])).toBeUndefined();
  });

  test('carries a full, valid entry and defaults label to key', () => {
    expect(
      coerceManifestProfiles([
        {
          key: 'elasticsearch',
          label: 'Elasticsearch advanced visibility',
          description: 'Heavier, opt-in',
          default: true,
        },
        { key: 'metrics' },
      ]),
    ).toEqual([
      {
        key: 'elasticsearch',
        label: 'Elasticsearch advanced visibility',
        description: 'Heavier, opt-in',
        default: true,
      },
      { key: 'metrics', label: 'metrics' },
    ]);
  });

  test('keeps default only when true; false is the same as absent', () => {
    expect(
      coerceManifestProfiles([
        { key: 'es', label: 'ES', default: false },
        { key: 'm', default: true },
      ]),
    ).toEqual([
      { key: 'es', label: 'ES' },
      { key: 'm', label: 'm', default: true },
    ]);
  });

  test('drops the whole entry when a field has a shape the apps schema rejects (#703)', () => {
    // The apps schema rejects each of these entries whole; the server used to keep them with the bad
    // field discarded, so a manifest apps CI refuses still offered a profile on the host.
    for (const bad of [
      { key: 'es', label: 'ES', default: 'yes' },
      { key: 'es', default: 1 },
      { key: 'es', default: null },
      { key: 'es', description: '  ' },
      { key: 'es', description: 5 },
      { key: 'es', label: '' },
      { key: 'es', label: '\t' },
      { key: 'es', label: null },
      { key: 'es', extra: 1 },
      { key: 'es', services: ['worker'] },
    ]) {
      expect(coerceManifestProfiles([bad])).toBeUndefined();
      expect(coerceManifestProfiles([bad, { key: 'ok' }])).toEqual([{ key: 'ok', label: 'ok' }]);
    }
  });

  test('collapses duplicate keys to the first occurrence and preserves order', () => {
    expect(
      coerceManifestProfiles([
        { key: 'a', label: 'first A' },
        { key: 'b', label: 'B' },
        { key: 'a', label: 'second A' },
      ]),
    ).toEqual([
      { key: 'a', label: 'first A' },
      { key: 'b', label: 'B' },
    ]);
  });

  test('refuses two different keys that map to the same HOLA_PROFILE_ variable (#702)', () => {
    expect(() => coerceManifestProfiles([{ key: 'gpu.cuda' }, { key: 'gpu-cuda' }])).toThrow(ManifestProfilesError);
    expect(() => coerceManifestProfiles([{ key: 'gpu.cuda' }, { key: 'gpu-cuda' }])).toThrow(
      "Manifest profiles 'gpu.cuda' and 'gpu-cuda' both map to the variable HOLA_PROFILE_GPU_CUDA; rename one of them.",
    );
    // Case alone is a different Compose profile but the same variable.
    expect(() => coerceManifestProfiles([{ key: 'Ollama' }, { key: 'ollama' }])).toThrow(/HOLA_PROFILE_OLLAMA/);
    // An exact duplicate is still collapsed, not refused.
    expect(coerceManifestProfiles([{ key: 'a' }, { key: 'a' }])).toEqual([{ key: 'a', label: 'a' }]);
  });
});

describe('profileEnvName (#702)', () => {
  test('uppercases the key and replaces every character outside [A-Z0-9] with _', () => {
    expect(profileEnvName('ollama')).toBe('HOLA_PROFILE_OLLAMA');
    expect(profileEnvName('gpu-cuda.v2')).toBe('HOLA_PROFILE_GPU_CUDA_V2');
    expect(profileEnvName('Search_2')).toBe('HOLA_PROFILE_SEARCH_2');
    expect(profileEnvName('a..b')).toBe('HOLA_PROFILE_A__B');
  });
});

describe('profileEnvironment (#702)', () => {
  test('one variable per declared profile: "true" when selected, "false" otherwise', () => {
    expect(profileEnvironment(['ollama', 'gpu-cuda.v2'], ['ollama'])).toEqual({
      HOLA_PROFILE_OLLAMA: 'true',
      HOLA_PROFILE_GPU_CUDA_V2: 'false',
    });
    expect(profileEnvironment(['ollama'], [])).toEqual({ HOLA_PROFILE_OLLAMA: 'false' });
    expect(profileEnvironment([], [])).toEqual({});
  });

  test('a selected key no longer declared still reads "true", agreeing with COMPOSE_PROFILES', () => {
    expect(profileEnvironment(['a'], ['a', 'gone'])).toEqual({ HOLA_PROFILE_A: 'true', HOLA_PROFILE_GONE: 'true' });
  });
});
