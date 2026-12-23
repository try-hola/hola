# Contract: Hola surfaces (types, API, refusal, CLI, dashboard)

All types live in `packages/shared/src/supply-chain.ts`, re-exported from `packages/shared/src/index.ts`; the SDK and CLI consume them. Vocabulary is the signature verdict's (`verified` / `unsigned` / `unverifiable`, `index.ts:1532`) — no parallel status set.

## Types

```ts
export type AttestationKind = 'sbom' | 'scan';
export type AttestationVerdict = {
  kind: AttestationKind;
  status: BundleSignatureStatus;            // reused
  reason: string;
  predicateType: string;
};
export type SupplyChainImage = {
  service: string; ref: string; digest: string; platforms: string[];
  coverage: { sbom: string[]; scan: boolean };   // platforms with a verified SBOM; covered by the verified scan
  sbomAvailable: boolean;
};
export type ScanSummaryView = {
  scanner: { name: string; version: string };
  db: { ref: string; updatedAt: string };
  scannedAt: string;
  images: Array<{ service: string; ref: string; platform: string;
    counts: { critical: number; high: number; medium: number; low: number; unknown: number };
    fixable: { critical: number; high: number };
    fixableIds: { critical: string[]; high: string[] };
    upstreamSignature: 'verified' | 'not-declared' | 'failed' }>;
  waivers: Array<{ id: string; repository: string; expires: string; reason?: string; issue?: string }>; // reason/issue: scan-summary.md A1
};
export type BundleSupplyChainRecord = {
  sbom: AttestationVerdict; scan: AttestationVerdict;
  grandfathered: boolean; required: boolean;
  digest?: string; trustSource: TrustSource; trustFingerprint?: string;   // fingerprint never served
  images: SupplyChainImage[];
  summary?: ScanSummaryView;                // only when scan.status === 'verified'
  policy: 'none' | 'optional' | 'required'; policySource?: SignaturePolicySource;
  fromCache: boolean; checkedAt: string;
};
export type DeploymentSupplyChain =
  | (Omit<BundleSupplyChainRecord, 'trustFingerprint'> & { trustChanged: boolean; uncoveredImages: string[] })
  | { status: 'not-recorded' };
export function coerceScanSummary(raw: unknown): ScanSummaryView | undefined;   // narrow, drops malformed input
```

Carriers: `BundleInfo.supplyChain` (`bundles.ts:36-48`); `GetCatalogAppVersionDetailResponse.bundleSupplyChain` (beside `bundleSignature`, `index.ts:2081`); the draft's `bundleSupplyChain` (beside `bundleSignature`, `draft.ts:94`), stripped from client patches like `bundleSignature` (`draft.ts:1155`); release record `supplyChain` (beside `signature`, `deployment.ts:12680`); `DeploymentDetail.supplyChain?: DeploymentSupplyChain` (beside `signature`, `index.ts:2727`). Served through a `withServedBundleSupplyChain` / `toDeploymentSupplyChain` pair in `signature-surface.ts` that strips the fingerprint and computes `trustChanged` the same way as `toDeploymentSignature` (`:111`).

## Refusal

`BundleError('SUPPLY_CHAIN_VERIFICATION_FAILED', …)` with message:

```text
SUPPLY_CHAIN_VERIFICATION_FAILED: <ref> is missing verified supply-chain attestations: sbom is <status> (<reason>); scan is <status> (<reason>). Refused under <describePolicyOrigin(policy, policySource)>.
```

`details`: `{ ref, digest, sbom: {status, reason}, scan: {status, reason}, policy, policySource, trustSource, grandfathered: false }`. The HTTP mapping is the same as `SIGNATURE_VERIFICATION_FAILED`. Under `optional`: a `warn` log with the same fields and the record carries the non-verified verdicts.

## API

| Method & path | Response | Notes |
|---|---|---|
| `GET /api/catalog/apps/:appId/versions/:version` | adds `bundleSupplyChain` | existing route (`server.ts:825-838`) |
| `GET /api/catalog/apps/:appId/versions/:version/sbom?image=<ref>&platform=<os/arch>&source=&channel=` | `application/spdx+json` body, `Content-Disposition: attachment` | **registered before** the version-detail route, whose regex `/versions/(.+)$` would otherwise capture `/sbom`; 404 `SBOM_NOT_AVAILABLE` unless the SBOM verdict is `verified` and covers that image/platform |
| `GET /api/deployments/:id` | adds `supplyChain` | existing |
| `GET /api/deployments/:id/sbom?image=<ref>&platform=<os/arch>` | as above, for the active release | same authorization as the deployment detail read |

SBOM bytes come only from `VerifiedDocumentStore` ([data-model.md](../data-model.md)). Nothing is scanned on the host.

SDK (`packages/sdk/src/index.ts`): `catalog.versionSbom(appId, version, { image, platform, source, channel })`, `deployments.sbom(deploymentId, { image, platform })` — both return text.

## CLI

| Command | Output |
|---|---|
| `hola show <deploymentId>` | adds a "Supply chain" block after the signature lines (`commands/deployments/show.ts:53`); `--json` includes `supplyChain` verbatim |
| `hola app inspect <appId> [--version <v>] [--source <id>] [--channel <c>] [--json]` | NEW, in the existing `app` group (`cli/src/index.ts:608`): signature line + supply-chain block for a catalog version, via `catalog.versionDetail` |
| `hola app sbom <deploymentId> --image <ref> --platform <os/arch> [-o <file>]` | NEW: writes the verified SBOM (stdout when no `-o`); exit 1 with the server's reason when unavailable |

Text vocabulary (shared by CLI and dashboard via one label module): `Supply chain: SBOM <verified|not verified|could not be checked>, scan <…>`; `Published before supply-chain attestations (grandfathered)`; `Scanned <date> with trivy <v>, DB <updatedAt>`; per image `<ref> [<platforms>]: CRITICAL <n> (<f> fixable) · HIGH <n> (<f> fixable) · MEDIUM <n> · LOW <n>`; `Waivers in effect: <id> (<repository>, until <date>)`, then per waiver that carries them (scan-summary.md A1) its reason and tracking issue; `Not covered by the bundle's attestations: <ref>`; `Not recorded (installed before supply-chain verification)`. The word "verified" appears only for a `verified` verdict. Counts are printed only from `summary` (i.e. a verified scan).

## Dashboard

One component, `packages/web/src/components/SupplyChainPanel.tsx` (props: `record: BundleSupplyChainRecord | DeploymentSupplyChain | undefined`, `sbomHref(image, platform)`), rendered on `DeploymentDetail.tsx` next to `SignatureBadge` (`:776`) and in the install wizard's Summary step (`InstallWizard.tsx`, step `summary`, `:70`; review copy `:2296`). States: verified (table of images, counts, fixable, waivers, scan date, SBOM download links), not verified (warning, no counts), could not be checked (neutral, not an error), grandfathered (informational line), not recorded, trust changed (reuses the signature wording), uncovered images (warning row). Keyboard-accessible disclosure; no new route (spec 016 owns navigation).
