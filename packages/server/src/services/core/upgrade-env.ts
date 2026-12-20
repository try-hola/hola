/**
 * Carry an operator's existing configuration forward onto a newer catalog
 * version, for the promote (upgrade) path in `server.ts`.
 *
 * Extracted from the route so the rule it encodes is testable on its own: the
 * merge decides what an upgrade does with every key the NEW version declares,
 * and getting it wrong either loses an operator's value or refuses the upgrade.
 */
import type { AppEnvVar } from '@hola/shared';
import { generateSecretValue, validateParamValue } from '@hola/shared/param-validate';

/**
 * Merge the deployment's current env values onto the new version's declared
 * `appEnv`, by key.
 *
 * `carriedAppEnv` is what the running release declares (its manifest's values).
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
): AppEnvVar[] {
  return draftAppEnv.map((entry) => {
    if (Object.prototype.hasOwnProperty.call(carriedAppEnv, entry.key)) {
      return { ...entry, value: carriedAppEnv[entry.key] };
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
