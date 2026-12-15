// The redaction rules live in @hola/shared so `hola doctor`, the support
// bundle and the server's diagnostics report apply exactly the same ones.
export {
  SECRET_KEY_RE,
  MIN_KNOWN_VALUE_LENGTH,
  isSecretKey,
  newRedactionContext,
  redactText,
  redactConfig,
  redactDeep,
  redactForDisplay,
} from '@hola/shared';
export type { RedactionRule, RedactionCounts, RedactionContext } from '@hola/shared';
