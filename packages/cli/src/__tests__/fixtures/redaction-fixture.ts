// Redaction fixture (spec 016, SC-004): a config and a blob of free text with
// at least ten distinct planted secret forms. Every value in `PLANTED` must be
// absent from anything the CLI prints or exports. All values are fake.

export const PLANTED = {
  apiKey: 'hk_live_9f8e7d6c5b4a39281706f5e4d3c2b1a0',
  bootstrapToken: 'akbt-71c0ffee-2b4d-4c9e-9a1f-0d3e5f7a9b11',
  dashboardPassword: 'Tr4efik-Dash-P4ss-xyz',
  cfToken: 'cf-dns-tok-AbCdEfGhIjKlMnOpQrStUvWx',
  awsAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  awsSecret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  bearerOnly: 'b3arer-0nly-t0ken-never-in-config-123456',
  jwt: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZG1pbiIsImlzcyI6Imh0dHBzOi8vYXV0aCJ9.c2lnbmF0dXJlLWJ5dGVz',
  urlPassword: 'regPassw0rd!x',
  cookie: 'sess-6f1c2a9d8e7b4c3a2f1e0d9c8b7a6f5e',
  flowToken: 'ft-8c7b6a5f4e3d2c1b0a9f8e7d',
  privateKeyBody: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
  paramSecret: 'q-param-s3cret-value-777',
} as const;

/** A parsed `.env`-shaped config carrying some of the planted secrets under secret-named keys. */
export const FIXTURE_CONFIG: Record<string, string> = {
  HOLA_DOMAIN: 'apps.example.test',
  HOLA_BASE_DOMAIN: 'example.test',
  HOLA_API_KEY: PLANTED.apiKey,
  HOLA_AUTHENTIK_BOOTSTRAP_TOKEN: PLANTED.bootstrapToken,
  TRAEFIK_DASHBOARD_PASSWORD: PLANTED.dashboardPassword,
  CF_DNS_API_TOKEN: PLANTED.cfToken,
  AWS_ACCESS_KEY_ID: PLANTED.awsAccessKeyId,
  AWS_SECRET_ACCESS_KEY: PLANTED.awsSecret,
  HOLA_AUTH_MODE: 'authentik',
  ACME_DNS_PROVIDER: 'cloudflare',
};

/** Free text (log lines, job errors) where secrets appear in context and by shape only. */
export const FIXTURE_TEXT = [
  `deploy failed: registry rejected token ${PLANTED.apiKey}`,
  `curl -H "Authorization: Bearer ${PLANTED.bearerOnly}" https://apps.example.test/api/health`,
  `oidc access token ${PLANTED.jwt} expired`,
  `pull from https://robot:${PLANTED.urlPassword}@registry.example.test/v2/ failed`,
  `Set-Cookie: __Host-hola_session=${PLANTED.cookie}; Path=/; Secure`,
  `recovery link https://auth.example.test/if/flow/recovery/?flow_token=${PLANTED.flowToken}`,
  `-----BEGIN RSA PRIVATE KEY-----\n${PLANTED.privateKeyBody}\n-----END RSA PRIVATE KEY-----`,
  `aws error for ${PLANTED.awsAccessKeyId}: access denied`,
  `client_secret=${PLANTED.paramSecret} rejected`,
  `cloudflare said: bad token ${PLANTED.cfToken}`,
  `dashboard password was ${PLANTED.dashboardPassword}`,
  `bootstrap ${PLANTED.bootstrapToken} used once`,
  'deployment gitea-ab12cd34 on apps.example.test version 1.22.3',
].join('\n');
