/**
 * Unit tests for coerceManifestAuth (epic #89, PR1).
 *
 * The catalog drops unknown manifest fields, so the `auth` block is coerced
 * defensively: well-formed blocks pass through, malformed ones degrade to
 * undefined (treated as no-auth) rather than throwing — a sloppy manifest must
 * never break catalog browsing or half-provision an app.
 */

import { describe, test, expect } from 'bun:test';
import { coerceManifestAuth } from '../../services/core/manifest-auth';
import type { LogContext, Logger } from '../../lib/logger';

describe('coerceManifestAuth', () => {
  test('returns undefined for missing/non-object input', () => {
    expect(coerceManifestAuth(undefined)).toBeUndefined();
    expect(coerceManifestAuth(null)).toBeUndefined();
    expect(coerceManifestAuth('native-oidc')).toBeUndefined();
    expect(coerceManifestAuth([])).toBeUndefined();
  });

  test('returns undefined for an unknown mode', () => {
    expect(coerceManifestAuth({ mode: 'magic' })).toBeUndefined();
  });

  test('coerces mode: none', () => {
    expect(coerceManifestAuth({ mode: 'none' })).toEqual({ mode: 'none' });
  });

  test('coerces a complete native-oidc block', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid', 'email'],
        env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC', redirectUri: 'RU' },
      },
      fallback: 'forward-auth',
    });
    expect(result).toEqual({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid', 'email'],
        env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC', redirectUri: 'RU' },
      },
      fallback: 'forward-auth',
    });
  });

  test('native-oidc env carries the explicit IdP endpoint names (authUrl/tokenUrl/userinfoUrl)', () => {
    // Regression: these optional names were silently dropped here, so the provisioner
    // never injected POSTIZ_OAUTH_AUTH_URL/TOKEN_URL/USERINFO_URL and apps that don't
    // discover endpoints from the issuer (e.g. Postiz) got a half-wired OIDC env and
    // 500'd on their login-link endpoint.
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/settings',
        scopes: ['openid', 'profile', 'email'],
        env: {
          issuer: 'POSTIZ_OAUTH_URL',
          clientId: 'POSTIZ_OAUTH_CLIENT_ID',
          clientSecret: 'POSTIZ_OAUTH_CLIENT_SECRET',
          authUrl: 'POSTIZ_OAUTH_AUTH_URL',
          tokenUrl: 'POSTIZ_OAUTH_TOKEN_URL',
          userinfoUrl: 'POSTIZ_OAUTH_USERINFO_URL',
        },
      },
    });
    expect(result?.oidc?.env).toEqual({
      issuer: 'POSTIZ_OAUTH_URL',
      clientId: 'POSTIZ_OAUTH_CLIENT_ID',
      clientSecret: 'POSTIZ_OAUTH_CLIENT_SECRET',
      authUrl: 'POSTIZ_OAUTH_AUTH_URL',
      tokenUrl: 'POSTIZ_OAUTH_TOKEN_URL',
      userinfoUrl: 'POSTIZ_OAUTH_USERINFO_URL',
    });
  });

  test('native-oidc env without redirectUri is valid (app derives its own redirect URI)', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/openid/callback',
        scopes: ['openid', 'email', 'profile'],
        env: {
          issuer: 'ACTUAL_OPENID_DISCOVERY_URL',
          clientId: 'ACTUAL_OPENID_CLIENT_ID',
          clientSecret: 'ACTUAL_OPENID_CLIENT_SECRET',
        },
      },
    });
    expect(result).toEqual({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/openid/callback',
        scopes: ['openid', 'email', 'profile'],
        env: {
          issuer: 'ACTUAL_OPENID_DISCOVERY_URL',
          clientId: 'ACTUAL_OPENID_CLIENT_ID',
          clientSecret: 'ACTUAL_OPENID_CLIENT_SECRET',
        },
      },
    });
  });

  test('native-oidc with an incomplete env mapping degrades to undefined', () => {
    expect(
      coerceManifestAuth({
        mode: 'native-oidc',
        oidc: { redirectPath: '/cb', scopes: ['openid'], env: { issuer: 'ISS', clientId: 'CID' } },
      }),
    ).toBeUndefined();
  });

  test('native-oidc missing the oidc block degrades to undefined', () => {
    expect(coerceManifestAuth({ mode: 'native-oidc' })).toBeUndefined();
  });

  test('native-oidc with a setup command and no env is valid', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid'],
        setup: {
          user: 'git',
          check: ['gitea', 'admin', 'auth', 'list'],
          checkMatch: 'authentik',
          command: ['gitea', 'admin', 'auth', 'add-oauth', '--key', '{{clientId}}'],
        },
      },
    });
    expect(result).toEqual({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid'],
        setup: {
          user: 'git',
          check: ['gitea', 'admin', 'auth', 'list'],
          checkMatch: 'authentik',
          command: ['gitea', 'admin', 'auth', 'add-oauth', '--key', '{{clientId}}'],
        },
      },
    });
  });

  test('native-oidc setup without a command argv degrades to undefined', () => {
    expect(
      coerceManifestAuth({
        mode: 'native-oidc',
        oidc: { redirectPath: '/cb', scopes: ['openid'], setup: { check: ['x'] } },
      }),
    ).toBeUndefined();
  });

  test('native-oidc carries staticEnv (the SSO enable flag/button label)', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid'],
        env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC' },
        staticEnv: { POSTIZ_GENERIC_OAUTH: 'true', NEXT_PUBLIC_POSTIZ_OAUTH_DISPLAY_NAME: 'Authentik' },
      },
    });
    expect(result?.oidc?.staticEnv).toEqual({
      POSTIZ_GENERIC_OAUTH: 'true',
      NEXT_PUBLIC_POSTIZ_OAUTH_DISPLAY_NAME: 'Authentik',
    });
  });

  test('native-oidc carries extraRedirectUris and a credentialsFile, and credentialsFile alone is a valid wiring mechanism', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        extraRedirectUris: ['https://${HOLA_APP_HOST}/user-settings', 'app.immich:///oauth-callback'],
        credentialsFile: { path: 'oidc.json' },
      },
    });
    expect(result).toEqual({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        extraRedirectUris: ['https://${HOLA_APP_HOST}/user-settings', 'app.immich:///oauth-callback'],
        credentialsFile: { path: 'oidc.json' },
      },
    });
  });

  test('native-oidc with neither env, setup, nor credentialsFile degrades to undefined', () => {
    expect(
      coerceManifestAuth({ mode: 'native-oidc', oidc: { redirectPath: '/cb', scopes: ['openid'] } }),
    ).toBeUndefined();
  });

  test('native-oidc carries a roleClaim (admin-by-group), claim required + defaults left to provisioner', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        credentialsFile: { path: 'oidc.json' },
        roleClaim: { claim: 'immich_role', adminGroup: 'hola-admins', adminValue: 'admin', memberValue: 'user' },
      },
    });
    expect(result?.oidc?.roleClaim).toEqual({
      claim: 'immich_role',
      adminGroup: 'hola-admins',
      adminValue: 'admin',
      memberValue: 'user',
    });
  });

  test('native-oidc roleClaim without a claim name is dropped (the rest still coerces)', () => {
    const result = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/cb',
        scopes: ['openid'],
        env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC' },
        roleClaim: { adminGroup: 'hola-admins' },
      },
    });
    expect(result?.oidc?.roleClaim).toBeUndefined();
    expect(result?.oidc?.env).toBeDefined();
  });

  test('native-oidc roleClaim carries shape "array" and "string" (#704)', () => {
    const base = {
      redirectPath: '/auth/openid/callback',
      scopes: ['openid', 'profile'],
      env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC' },
    };
    for (const shape of ['array', 'string'] as const) {
      const result = coerceManifestAuth({
        mode: 'native-oidc',
        oidc: { ...base, roleClaim: { claim: 'abs_groups', shape } },
      });
      expect(result?.oidc?.roleClaim).toEqual({ claim: 'abs_groups', shape });
    }
    // Absent shape stays absent (the provisioner defaults it to a string).
    const plain = coerceManifestAuth({ mode: 'native-oidc', oidc: { ...base, roleClaim: { claim: 'abs_groups' } } });
    expect(plain?.oidc?.roleClaim).toEqual({ claim: 'abs_groups' });
  });

  test('native-oidc roleClaim with an unknown shape is dropped whole (the rest still coerces) (#704)', () => {
    for (const shape of ['list', 'Array', '', 1, true, null, ['array']]) {
      const result = coerceManifestAuth({
        mode: 'native-oidc',
        oidc: {
          redirectPath: '/cb',
          scopes: ['openid'],
          env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC' },
          roleClaim: { claim: 'abs_groups', shape },
        },
      });
      expect(result?.oidc?.roleClaim).toBeUndefined();
      expect(result?.oidc?.env).toBeDefined();
    }
  });

  test('a dropped roleClaim shape is logged with the app and the bad value (#704)', () => {
    const warnings: Array<{ message: string; context?: LogContext }> = [];
    const logger: Logger = {
      debug: () => {},
      info: () => {},
      warn: (message, context) => warnings.push({ message, context }),
      error: () => {},
      child: () => logger,
    };
    const oidc = {
      redirectPath: '/cb',
      scopes: ['openid'],
      env: { issuer: 'ISS', clientId: 'CID', clientSecret: 'SEC' },
    };
    const result = coerceManifestAuth(
      { mode: 'native-oidc', oidc: { ...oidc, roleClaim: { claim: 'abs_groups', shape: 'list' } } },
      logger,
      { appId: 'audiobookshelf', version: '2.17.0' },
    );
    expect(result?.oidc?.roleClaim).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toMatch(/roleClaim/);
    expect(warnings[0]?.context).toMatchObject({ appId: 'audiobookshelf', version: '2.17.0', shape: 'list' });

    // A valid shape, or none, warns about nothing.
    coerceManifestAuth({ mode: 'native-oidc', oidc: { ...oidc, roleClaim: { claim: 'g', shape: 'array' } } }, logger);
    coerceManifestAuth({ mode: 'native-oidc', oidc: { ...oidc, roleClaim: { claim: 'g' } } }, logger);
    expect(warnings).toHaveLength(1);
  });

  test('native-oidc credentialsFile missing its path degrades to undefined', () => {
    expect(
      coerceManifestAuth({
        mode: 'native-oidc',
        oidc: { redirectPath: '/cb', scopes: ['openid'], credentialsFile: {} },
      }),
    ).toBeUndefined();
  });

  test('coerces native-ldap and forward-auth blocks', () => {
    expect(
      coerceManifestAuth({
        mode: 'native-ldap',
        ldap: { env: { host: 'H', port: 'P', bindDn: 'B', bindPassword: 'PW', baseDn: 'BD' } },
      }),
    ).toEqual({
      mode: 'native-ldap',
      ldap: { env: { host: 'H', port: 'P', bindDn: 'B', bindPassword: 'PW', baseDn: 'BD' } },
    });

    expect(coerceManifestAuth({ mode: 'forward-auth' })).toEqual({ mode: 'forward-auth', forwardAuth: {} });
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { allowedGroups: ['admins'] } })).toEqual({
      mode: 'forward-auth',
      forwardAuth: { allowedGroups: ['admins'] },
    });
  });

  test('coerces forward-auth bypassPaths and drops invalid prefixes (#356)', () => {
    // Valid prefixes are kept alongside allowedGroups.
    expect(
      coerceManifestAuth({
        mode: 'forward-auth',
        forwardAuth: { allowedGroups: ['admins'], bypassPaths: ['/api/v1/setup/'] },
      }),
    ).toEqual({
      mode: 'forward-auth',
      forwardAuth: { allowedGroups: ['admins'], bypassPaths: ['/api/v1/setup/'] },
    });

    // Entries not starting with `/`, the whole-app `/`, and non-strings are dropped;
    // when nothing valid survives, `bypassPaths` is omitted entirely.
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { bypassPaths: ['no-slash', '/', 123] } })).toEqual({
      mode: 'forward-auth',
      forwardAuth: {},
    });

    // A mix keeps only the valid entries.
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { bypassPaths: ['/', '/hooks/', 'x'] } })).toEqual({
      mode: 'forward-auth',
      forwardAuth: { bypassPaths: ['/hooks/'] },
    });
  });

  test('coerces forward-auth protectedBypassPaths alongside plain bypassPaths, same validation', () => {
    // Valid protectedBypassPaths prefixes are kept alongside plain bypassPaths —
    // the two lists are independent and both may be present at once.
    expect(
      coerceManifestAuth({
        mode: 'forward-auth',
        forwardAuth: { bypassPaths: ['/api/v1/setup/'], protectedBypassPaths: ['/opds', '/kobo/'] },
      }),
    ).toEqual({
      mode: 'forward-auth',
      forwardAuth: { bypassPaths: ['/api/v1/setup/'], protectedBypassPaths: ['/opds', '/kobo/'] },
    });

    // protectedBypassPaths alone (no plain bypassPaths) is valid.
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['/opds'] } })).toEqual({
      mode: 'forward-auth',
      forwardAuth: { protectedBypassPaths: ['/opds'] },
    });

    // Same validation as bypassPaths: entries not starting with `/`, the
    // whole-app `/`, and non-strings are dropped; nothing valid surviving omits
    // the field entirely.
    expect(
      coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['no-slash', '/', 123] } }),
    ).toEqual({ mode: 'forward-auth', forwardAuth: {} });

    // A mix keeps only the valid entries.
    expect(
      coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['/', '/opds', 'x'] } }),
    ).toEqual({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['/opds'] } });
  });

  test('coerces forward-auth bypassAuthPasswordEnv alongside protectedBypassPaths', () => {
    // The env-var key naming the app's own defaultEnv secret is kept verbatim.
    expect(
      coerceManifestAuth({
        mode: 'forward-auth',
        forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: 'OPDS_BYPASS_PASSWORD' },
      }),
    ).toEqual({
      mode: 'forward-auth',
      forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: 'OPDS_BYPASS_PASSWORD' },
    });

    // Not a plain non-empty string (missing, empty, or wrong type) → omitted entirely.
    expect(
      coerceManifestAuth({
        mode: 'forward-auth',
        forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: '' },
      }),
    ).toEqual({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['/opds'] } });
    expect(
      coerceManifestAuth({
        mode: 'forward-auth',
        forwardAuth: { protectedBypassPaths: ['/opds'], bypassAuthPasswordEnv: 123 },
      }),
    ).toEqual({ mode: 'forward-auth', forwardAuth: { protectedBypassPaths: ['/opds'] } });
  });

  test('coerces forward-auth identitySecretEnv as a plain key name', () => {
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { identitySecretEnv: 'IDENTITY_SECRET' } })).toEqual(
      { mode: 'forward-auth', forwardAuth: { identitySecretEnv: 'IDENTITY_SECRET' } },
    );
    expect(coerceManifestAuth({ mode: 'forward-auth', forwardAuth: { identitySecretEnv: '' } })).toEqual({
      mode: 'forward-auth',
      forwardAuth: {},
    });
    // Only forward-auth mode parses forwardAuth at all.
    expect(
      coerceManifestAuth({ mode: 'native-oidc', forwardAuth: { identitySecretEnv: 'IDENTITY_SECRET' } })?.forwardAuth,
    ).toBeUndefined();
  });
});
