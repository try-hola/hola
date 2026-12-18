/**
 * What the gateway should serve right now, as the deployment service sees it
 * (spec 002, slice 03, D03-1): the renderer's targets plus one status row per
 * consented endpoint. Names, numbers and ids only; the bearer value never
 * appears here.
 */
import type { McpTargetStatus } from '@hola/shared';

import type { McpRenderTarget } from './types';

export interface McpDesiredTargets {
  /** Targets whose address (and, for bearer, credential file) is in hand this pass. */
  targets: McpRenderTarget[];
  /** One row per consented endpoint of an enabled deployment, rendered or not. */
  statuses: McpTargetStatus[];
  /** Every deployment id that exists (the ledger retires ids of any other). */
  deploymentIds: string[];
  /**
   * Masks the upstream secrets of this pass in a piece of text (a validator's last line, a reload
   * error) before it is shown. A closure, so no value is ever part of the returned data.
   */
  redact?: (text: string) => string;
}

export interface McpDesiredOptions {
  /** Deployments withdrawn for the lifecycle step in progress: reported `excluded`, never rendered. */
  excluded?: ReadonlySet<string>;
}
