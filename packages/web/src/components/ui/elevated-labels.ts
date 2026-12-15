import type { ElevatedPermissionType } from '@hola/shared';

/**
 * Operator-facing name for each elevated-permission type (spec 012). One table
 * for the install wizard's consent rows and the deployment grants panel, so the
 * operator sees a permission under the same name where it is asked for and
 * where it is held. A `Record` over the shared union: a new type fails the
 * typecheck here until it is named.
 */
export const ELEVATED_LABEL: Record<ElevatedPermissionType, string> = {
  'allow-privilege-escalation': 'Allow privilege escalation (sudo / root)',
  privileged: 'Run privileged (full host access)',
};
