/**
 * hola#738 item 4 (slice 06, T703): a `generate`d secret is filled BEFORE finalize resolves
 * `mcp.endpoints[].secretEnv`. The pilot bundles name a required, generated token as the endpoint's
 * `secretEnv`; this proves the order on the real draft and deployment services with a bundle of that shape.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import { generateSecretValue } from '@hola/shared/param-validate';
import type { AppEnvVar } from '@hola/shared';

import { DraftValidationError } from '../../middleware/error-mapping';
import { makeMcpSystem, MCP_APPS, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

/** What the install wizard does (InstallWizard.tsx) and `hola install` does for a non-interactive install. */
const fillGenerated = (env: AppEnvVar[]): AppEnvVar[] =>
  env.map((e) => (e.generate && !e.value ? { ...e, value: generateSecretValue(e.generate) } : e));

describe('generated secret named by an mcp endpoint', () => {
  test('the bundle ships the secret empty: nothing is minted by the catalog', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-generated', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(draftId);
    expect(draft.appEnv.find((e) => e.key === 'APP_MCP_TOKEN')!.value).toBe('');
  });

  test('finalize refuses the unfilled required secret, naming the key: the fill must come first', async () => {
    sys = await makeMcpSystem({ provider: true, validation: 'real' });
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-generated', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: MCP_APPS['mcp-generated']!.compose });
    let thrown: unknown;
    try {
      await sys.drafts.finalizeDraft(draftId);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DraftValidationError);
    const issues = (thrown as DraftValidationError).issues;
    expect(issues.some((i) => i.code === 'PARAM_REQUIRED_MISSING' && i.path === 'env.APP_MCP_TOKEN')).toBe(true);
    // Nothing else in the bundle is what finalize refuses: the empty secret is the whole reason.
    expect(issues.filter((i) => i.severity === 'error').map((i) => i.path)).toEqual(['env.APP_MCP_TOKEN']);
  });

  test('with finalize bypassed, an unfilled secret still leaves the endpoint invalid (secret-empty), never routed', async () => {
    // The stub accepts every draft, so this reaches the endpoint resolver with the secret still empty:
    // the second line of defence behind the finalize refusal above.
    sys = await makeMcpSystem({ provider: true });
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-generated', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: MCP_APPS['mcp-generated']!.compose });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'mcp-generated' });
    const state = (await sys.deployments.getDeployment(created.deploymentId)).contracts?.mcp?.participation.find(
      (p) => p.endpointId === 'notes',
    );
    expect(state).toEqual({ endpointId: 'notes', state: 'invalid', reason: 'secret-empty' });
  });

  test('after the fill, finalize succeeds and the endpoint is consentable with the minted token', async () => {
    sys = await makeMcpSystem({ provider: true, validation: 'real' });
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-generated', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(draftId);
    await sys.drafts.updateDraft(draftId, {
      composeOverride: MCP_APPS['mcp-generated']!.compose,
      appEnv: fillGenerated(draft.appEnv),
    });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'mcp-generated', mcpConsents: ['notes'] });
    expect(created.deploymentId).toBeTruthy();
    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.mcpConsents?.map((c) => c.endpointId)).toEqual(['notes']);
    const state = detail.contracts?.mcp?.participation.find((p) => p.endpointId === 'notes');
    expect(state).toEqual({ endpointId: 'notes', state: expect.stringMatching(/^(consented|active|degraded)$/) });
  });
});
