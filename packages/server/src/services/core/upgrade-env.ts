/**
 * Carry an operator's existing configuration forward onto a newer catalog
 * version, for the promote (upgrade) path in `server.ts`.
 *
 * Extracted from the route so the rule it encodes is testable on its own: the
 * merge decides what an upgrade does with every key the NEW version declares,
 * and getting it wrong either loses an operator's value or refuses the upgrade.
 */
import { withOperatorSet, type AppEnvVar } from '@hola/shared';
import { BASE_DOMAIN_TOKEN } from '@hola/shared/compose-validate';
import { generateSecretValue, validateParamValue } from '@hola/shared/param-validate';

import { parseComposeDefaultsFromText } from './compose-parser';

/**
 * Merge the deployment's current env values onto the new version's declared
 * `appEnv`, by key.
 *
 * `carriedAppEnv` is what the running release declares (its manifest's values),
 * minus every compose-harvested (`autoDetected`) row the operator never set
 * that is still at the value its own release's bundle harvested (hola#781,
 * `isUntouchedAutoDetected`): that text is the bundle's, not the operator's, so
 * case 3 gives the key the new bundle's harvested value.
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
 * install's environment record as `carriedAppEnv`, minus the untouched
 * harvested defaults `splitRestoreEnvRecord` moves to `harvestedAppEnv`
 * (hola#784), and remembers nothing; a
 * restore WITHOUT carry-forward does not merge at all, so every key gets the
 * fresh-install default (for the MCP pilot's direct-route setting,
 * `gateway-only`). That is deliberate (hola#770, case 2): it fails closed.
 *
 * Edit provenance (`AppEnvVar.operatorSet`, hola#781): `operatorSet` names the
 * carried and remembered keys the operator set. A row whose value comes from
 * case 1 or 1a keeps that mark, so it is carried again by every later upgrade,
 * rollback and restore; every other row is written by Hola (the running value
 * of an untouched harvested default, `upgradeValue`, a minted secret, a
 * default) and is left unmarked. The caller writes the result with
 * `EnvWriteProvenance` `carried`, which keeps these marks as given.
 *
 * Ports are deliberately not handled here — the new version's compose defines
 * its own.
 */
export function mergeUpgradeAppEnv(
  draftAppEnv: AppEnvVar[],
  carriedAppEnv: Record<string, string>,
  rememberedAppEnv: Record<string, string> = {},
  harvestedAppEnv: Record<string, string> = {},
  operatorSet: ReadonlySet<string> = new Set(),
): AppEnvVar[] {
  return draftAppEnv.map((seeded) => {
    const entry = withOperatorSet(seeded, false);
    const carried = (value: string) => withOperatorSet({ ...entry, value }, operatorSet.has(entry.key));
    if (Object.prototype.hasOwnProperty.call(carriedAppEnv, entry.key)) {
      return carried(carriedAppEnv[entry.key]);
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
        return carried(remembered);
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
 * from one release's stored compose text (hola#781).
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
export function autoDetectedSeedValues(composeText: string, baseDomain?: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!composeText.trim()) return out;
  for (const row of parseComposeDefaultsFromText(composeText, 'release compose').environment) {
    const values = out.get(row.key) ?? new Set<string>();
    values.add(row.value);
    if (baseDomain && row.value.includes(BASE_DOMAIN_TOKEN)) {
      values.add(row.value.replaceAll(BASE_DOMAIN_TOKEN, baseDomain));
    }
    out.set(row.key, values);
  }
  return out;
}

/**
 * Whether a stored row is a compose-harvested default nobody changed, which an
 * upgrade must not carry (hola#781): the new release's own harvested value
 * applies instead.
 *
 * `seeded` is what the bundle of the release that HOLDS the row harvested
 * (`autoDetectedSeedValues` of that release's compose): for the running
 * release's rows, the running release's own bundle. The row is untouched when
 * it is `autoDetected`, not marked `operatorSet`, and still at that value.
 *
 * - A row marked `operatorSet` is the operator's, whatever its value: an
 *   operator who pinned `LOG_LEVEL=info` keeps it even after the bundle moved
 *   to `debug` and back.
 * - A row with no mark is either one Hola wrote or one stored before Hola
 *   recorded provenance. Both are judged only against the holding release's
 *   own bundle, never against any other release's: a legacy row an operator set
 *   to a value some OLDER bundle happened to use cannot be told apart from one
 *   an earlier upgrade carried there by mistake, so it is kept. That gives up
 *   repairing records the pre-#781 rule left at an older bundle's value, so as
 *   never to drop a value an operator chose.
 */
export function isUntouchedAutoDetected(row: AppEnvVar, seeded: Map<string, Set<string>>): boolean {
  return row.autoDetected === true && row.operatorSet !== true && (seeded.get(row.key)?.has(row.value ?? '') ?? false);
}

/**
 * Split a restore source's environment record (`env.json`) into what a
 * restore-on-install carries (`mergeUpgradeAppEnv`'s `carriedAppEnv`) and the
 * untouched harvested defaults it does not (its `harvestedAppEnv`), so a
 * restore applies the upgrade's rule (hola#784, after hola#781).
 *
 * The record holds values only: it does not say which rows were harvested from
 * the bundle's compose. That is judged on the source deployment's active
 * release, the one the record is written from: `sourceHarvested` is its
 * `ActiveConfig.harvestedAppEnv`, the rows `isUntouchedAutoDetected` found
 * there. A record value is untouched when the record does not mark its key
 * (`recordOperatorSet`) and it equals that release's untouched value for the
 * key. Any other value is carried as before:
 *
 * - a key the record marks is the operator's, whatever the release says;
 * - a value that differs from the release's row (a record written by an
 *   earlier release than the active one) cannot be judged against a bundle
 *   that did not write it, so it is kept, as `isUntouchedAutoDetected` keeps a
 *   row judged against any release but its own;
 * - with no `sourceHarvested` (the source release's manifest could not be
 *   read) nothing can be judged, so every value is kept.
 *
 * A record written before Hola recorded provenance marks nothing: its values
 * are judged like the unmarked rows of the release that wrote it, exactly as
 * an upgrade of that release would judge them.
 */
export function splitRestoreEnvRecord(
  env: Record<string, string>,
  recordOperatorSet: ReadonlySet<string>,
  sourceHarvested: Record<string, string> = {},
): { carried: Record<string, string>; harvested: Record<string, string> } {
  const carried: Record<string, string> = {};
  const harvested: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const untouched =
      !recordOperatorSet.has(key) && Object.hasOwn(sourceHarvested, key) && sourceHarvested[key] === value;
    if (untouched) harvested[key] = value;
    else carried[key] = value;
  }
  return { carried, harvested };
}
