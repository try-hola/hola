/**
 * Carry an operator's existing configuration forward onto a newer catalog
 * version, for the promote (upgrade) path in `server.ts`.
 *
 * Extracted from the route so the rule it encodes is testable on its own: the
 * merge decides what an upgrade does with every key the NEW version declares,
 * and getting it wrong either loses an operator's value or refuses the upgrade.
 */
import type { AppEnvVar } from '@hola/shared';
import { BASE_DOMAIN_TOKEN } from '@hola/shared/compose-validate';
import { generateSecretValue, validateParamValue } from '@hola/shared/param-validate';

import { parseComposeDefaultsFromText } from './compose-parser';

/**
 * Merge the deployment's current env values onto the new version's declared
 * `appEnv`, by key.
 *
 * `carriedAppEnv` is what the running release declares (its manifest's values),
 * minus every compose-harvested (`autoDetected`) row still at a value its bundle
 * seeded (hola#781, `isUntouchedAutoDetected`): that text is the bundle's, not
 * the operator's, so case 3 gives the key the new bundle's harvested value.
 * `rememberedAppEnv` is the last value of each key the running release does NOT
 * declare but an earlier release of this deployment did (hola#770): a rollback,
 * or an upgrade, to a release without the key leaves it there, read from that
 * earlier release's manifest (`getActiveConfig().retainedAppEnv`). Only keys the
 * new version declares are ever emitted, so a remembered value never reaches
 * the env of a release that does not declare its key.
 *
 * Cases, in order:
 *
 *  1. **The running release declares the key** → its value wins. The operator's
 *     configuration survives the upgrade; the new version's catalog default is
 *     only a default.
 *  1'. **The running release held the key only as its bundle's untouched
 *     harvested default (`harvestedAppEnv`, hola#781) and the new version
 *     DECLARES it in its manifest** (the new row is not `autoDetected`) → that
 *     running value, when it is valid for the new spec. #781 lets a new
 *     bundle's HARVESTED value replace an old harvested one; it does not let a
 *     bundle that turns a compose literal into a declared setting swap the
 *     value the app has been running with for a freshly generated secret (case
 *     2: a database initialised with the old password stops accepting the app)
 *     or leave a now-required key empty (case 3: the upgrade is refused with no
 *     way to supply it). That is what every upgrade before #781 did.
 *  1a. **The key is remembered from an earlier release, and the remembered value
 *     is valid for the new version's spec of the key** (`validateParamValue`) →
 *     that value (hola#770). Without it an operator who set
 *     `*_MCP_DIRECT_ROUTE=gateway-only`, rolled back to a release that does not
 *     declare the key and upgraded again got `upgradeValue` (`direct`) back: a
 *     setting the operator had tightened was loosened without asking. A
 *     remembered value that no longer validates (the new version narrowed the
 *     key) is ignored and the cases below apply.
 *  1b. **The new version introduces a key that declares `upgradeValue`** → that
 *     value (spec 002 slice 06, Pending 12 (A)), instead of the fresh-install
 *     default. A bundle uses it when a new setting's default would change what an
 *     existing install does. It applies only when the running release did not
 *     declare the key and nothing is remembered for it; a declared key (even
 *     empty) keeps its own value (case 1).
 *  2. **The new version introduces a key with a `generate` recipe and no value**
 *     → mint one (#458). This is the same thing install does — the wizard fills
 *     generated secrets before finalize — and without it an app that adds a
 *     generated secret in a patch release refuses to upgrade for every existing
 *     install, with `<label> is required` and no way to supply it (`hola upgrade`
 *     has no `--set`). A generated secret is by definition one the platform is
 *     free to invent, so there is nothing to ask the operator.
 *  3. **Otherwise** → the new version's own default rides through untouched,
 *     including a required-but-empty key, which finalize will reject with a
 *     message naming it. That refusal is correct: a value with real-world meaning
 *     (an external API token, an email address) must not be fabricated.
 *
 * A restore-on-install with carry-forward (`draft.ts`) merges the source
 * install's environment record as `carriedAppEnv` and remembers nothing; a
 * restore WITHOUT carry-forward does not merge at all, so every key gets the
 * fresh-install default (for the MCP pilot's direct-route setting,
 * `gateway-only`). That is deliberate (hola#770, case 2): it fails closed.
 *
 * Ports are deliberately not handled here — the new version's compose defines
 * its own.
 */
export function mergeUpgradeAppEnv(
  draftAppEnv: AppEnvVar[],
  carriedAppEnv: Record<string, string>,
  rememberedAppEnv: Record<string, string> = {},
  harvestedAppEnv: Record<string, string> = {},
): AppEnvVar[] {
  return draftAppEnv.map((entry) => {
    if (Object.prototype.hasOwnProperty.call(carriedAppEnv, entry.key)) {
      return { ...entry, value: carriedAppEnv[entry.key] };
    }
    if (entry.autoDetected !== true && Object.prototype.hasOwnProperty.call(harvestedAppEnv, entry.key)) {
      const running = harvestedAppEnv[entry.key];
      if (validateParamValue(entry, running).every((i) => i.severity !== 'error')) {
        return { ...entry, value: running };
      }
    }
    if (Object.prototype.hasOwnProperty.call(rememberedAppEnv, entry.key)) {
      const remembered = rememberedAppEnv[entry.key];
      if (validateParamValue(entry, remembered).every((i) => i.severity !== 'error')) {
        return { ...entry, value: remembered };
      }
    }
    if (entry.upgradeValue !== undefined) {
      return { ...entry, value: entry.upgradeValue };
    }
    if (entry.generate && !entry.value) {
      return { ...entry, value: generateSecretValue(entry.generate) };
    }
    return entry;
  });
}

/**
 * Every value a bundle seeded into an `autoDetected` row, by key, harvested
 * from the compose texts of a deployment's releases (hola#781).
 *
 * An `autoDetected` row is not something the operator configured: the draft
 * harvested it from the bundle's own compose `environment:` block
 * (`parseComposeDefaults`), template text included (Omnigraph's
 * `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON: '{"hola-admin":"${OMNIGRAPH_TOKEN}"}'`).
 * Carried forward by `mergeUpgradeAppEnv` case 1 like an operator's value, the
 * previous bundle's text outlived every upgrade that changed it: the new
 * release's record (and so `hola config` and the Configuration tab) kept it,
 * and `materializeCompose` wrote it to `runtime/.env`, where a compose that
 * interpolates the key (`${KEY:-new default}`) would hand it to the container.
 *
 * Each value is recorded both as harvested and with `${HOLA_BASE_DOMAIN}`
 * resolved, the way a draft seeds it (`RealDraftService.resolvePlatformTokens`
 * resolves it when the draft service knows the base domain).
 */
export function autoDetectedSeedValues(composeTexts: Iterable<string>, baseDomain?: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const text of composeTexts) {
    if (!text.trim()) continue;
    for (const row of parseComposeDefaultsFromText(text, 'release compose').environment) {
      const values = out.get(row.key) ?? new Set<string>();
      values.add(row.value);
      if (baseDomain && row.value.includes(BASE_DOMAIN_TOKEN)) {
        values.add(row.value.replaceAll(BASE_DOMAIN_TOKEN, baseDomain));
      }
      out.set(row.key, values);
    }
  }
  return out;
}

/**
 * Whether a stored row is a compose-harvested default nobody changed: it is
 * `autoDetected` and still holds a value one of the deployment's bundles seeded
 * for its key (`autoDetectedSeedValues`). Such a row is the bundle's, not the
 * operator's, so an upgrade must not carry it (hola#781): the new release's own
 * harvested value applies. A row the operator edited (Configuration tab, PATCH)
 * holds some other value and is carried as before. Comparing against EVERY
 * release, not only the running one, also lets the next upgrade repair a record
 * an earlier upgrade already left stale.
 */
export function isUntouchedAutoDetected(row: AppEnvVar, seeded: Map<string, Set<string>>): boolean {
  return row.autoDetected === true && (seeded.get(row.key)?.has(row.value ?? '') ?? false);
}
