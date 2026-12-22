/**
 * Why a `composeLiteral` setting (hola#788) cannot be edited, and how the
 * bundle author can change that: the bundle's Compose file sets the value as a
 * literal, which wins over anything Hola stores for it.
 */
export function composeLiteralExplanation(key: string): string {
  return `Fixed by the app's bundle: its Compose file sets this value directly, so it cannot be changed here. The bundle author can make it editable by writing ${key}: \${${key}:-<default>}.`;
}
