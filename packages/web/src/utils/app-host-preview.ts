import { APP_HOST_TOKEN } from '@hola/shared/compose-validate';

/**
 * What a `${HOLA_APP_HOST}` value will become for the install being configured
 * (spec 015, hola#624). The draft keeps the token literal until the deployment
 * exists; the wizard previews it from the host the entered name resolves to.
 * Undefined when the value has no token or the host is not known yet — the
 * value itself is never rewritten.
 */
export function previewAppHost(value: string, host: string | undefined | null): string | undefined {
  if (!host || !value.includes(APP_HOST_TOKEN)) return undefined;
  return value.replaceAll(APP_HOST_TOKEN, host);
}
