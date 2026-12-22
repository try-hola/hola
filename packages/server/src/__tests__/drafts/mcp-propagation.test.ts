/**
 * The `mcp` block travels catalog → draft → finalized manifest → release → deployment
 * unchanged, with the finalize-time resolution inside the checksummed spec (spec 002, slice 02).
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { makeMcpSystem, MCP_APPS, type McpSystem } from '../deployments/mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

describe('mcp propagation', () => {
  test('the draft carries the block, finalize resolves it, and the spec checksum covers the resolution', async () => {
    sys = await makeMcpSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-app', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(draftId);
    expect(draft.mcp?.map((e) => e.id)).toEqual(['notes', 'broken']);
    expect(draft.accepts).toEqual(['mcp@1']);
    await sys.drafts.updateDraft(draftId, { composeOverride: MCP_APPS['mcp-app']!.compose });
    const { spec, checksum } = await sys.drafts.finalizeDraft(draftId);
    const s = spec as { mcp?: unknown[]; mcpResolution?: Record<string, unknown> };
    expect(s.mcp).toHaveLength(2);
    expect(s.mcpResolution).toEqual({
      notes: { status: 'ok', path: '/mcp/default/' },
      broken: { status: 'invalid', reason: 'service-missing' },
    });

    // The same draft with the bank changed resolves a different path: the checksum moves.
    const other = await sys.drafts.createDraft({ appId: 'mcp-app', version: '1.0.0' });
    await sys.drafts.updateDraft(other.draftId, {
      composeOverride: MCP_APPS['mcp-app']!.compose,
      appEnv: [
        { key: 'APP_MCP_TOKEN', value: 'tok-x', isSecret: true },
        { key: 'APP_BANK', value: 'sales', isSecret: false },
      ] as never,
    });
    const changed = await sys.drafts.finalizeDraft(other.draftId);
    expect((changed.spec as { mcpResolution: Record<string, { path?: string }> }).mcpResolution.notes!.path).toBe(
      '/mcp/sales/',
    );
    expect(changed.checksum).not.toBe(checksum);
  });

  test('the create-draft response carries the same block, so the wizard needs no second draft read (#763)', async () => {
    sys = await makeMcpSystem();
    const created = await sys.drafts.createDraft({ appId: 'mcp-app', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(created.draftId);
    expect(created.mcp?.map((e) => e.id)).toEqual(['notes', 'broken']);
    expect(created.mcp).toEqual(draft.mcp!);
    // An app with no block gets no key at all.
    const plain = await sys.drafts.createDraft({ appId: 'plain-app', version: '1.0.0' });
    expect('mcp' in plain).toBe(false);
  });

  test('a draft without MCP has neither field, and its spec is what it was before the feature', async () => {
    sys = await makeMcpSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'plain-app', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: MCP_APPS['plain-app']!.compose });
    const { spec } = await sys.drafts.finalizeDraft(draftId);
    expect('mcp' in (spec as object) && (spec as { mcp?: unknown }).mcp !== undefined).toBe(false);
    expect((spec as { mcpResolution?: unknown }).mcpResolution).toBeUndefined();
  });

  test('a block without accepts mcp@1 registers nothing', async () => {
    sys = await makeMcpSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'mcp-no-accepts', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: MCP_APPS['mcp-no-accepts']!.compose });
    const { spec } = await sys.drafts.finalizeDraft(draftId);
    expect((spec as { mcp?: unknown }).mcp).toBeUndefined();
    expect((spec as { mcpResolution?: unknown }).mcpResolution).toBeUndefined();
  });

  test('the release and the deployment detail read the declaration back', async () => {
    sys = await makeMcpSystem();
    const created = await sys.install('mcp-app');
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.contracts?.accepts).toEqual(['mcp@1']);
    expect(d.contracts?.mcp?.endpoints.map((e) => e.id)).toEqual(['notes', 'broken']);
    expect(d.contracts?.mcp?.resolution.notes).toEqual({ status: 'ok', path: '/mcp/default/' });
    expect(d.contracts?.mcp?.resolution.broken).toEqual({ status: 'invalid', reason: 'service-missing' });
  });
});
