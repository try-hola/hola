# Specification Quality Checklist: Aggregated MCP Endpoint

**Purpose**: Validate that the MCP aggregation specification is complete enough to hand to a
planning agent without re-deciding product scope or security boundaries.

**Created**: 2026-07-11

**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] User outcome and system boundary are explicit.
- [x] Fixed architecture decisions are separated from planning details.
- [x] Goals and non-goals bound the MVP.
- [x] Terminology is defined.
- [x] User stories are prioritized and independently testable.
- [x] Edge cases cover lifecycle, protocol, auth, network, and secret failures.

## Contract Completeness

- [x] Manifest shape, field semantics, propagation, and validation rules are defined.
- [x] Public URL, canonical resource URI, Traefik behavior, and hostname reservation are defined.
- [x] Docker container and network topology are defined.
- [x] Target/tool naming and collision behavior are defined.
- [x] Desired-state source of truth and lifecycle ordering are defined.
- [x] Runtime state and key entities are defined without making gateway state authoritative.
- [x] Control-plane status and token-management behaviors are defined.

## Authentication and Security

- [x] MCP-native OAuth is distinguished from browser forward-auth.
- [x] Pre-registered public client + PKCE MVP behavior is explicit.
- [x] Authentik DCR limitation is explicit and not represented as solved.
- [x] Resource/audience validation is mandatory.
- [x] MCP token fallback is separate from the Hola admin key.
- [x] External client credentials and upstream credentials are separated.
- [x] Upstream secret references, redaction, storage, and deletion rules are defined.
- [x] SSRF, arbitrary command, public admin, and host-port protections are explicit.
- [x] Security invariants are listed as release blockers.

## Lifecycle and Reliability

- [x] Install, restart, stop, promote, rollback, delete, startup, and gateway-restart behavior are
  specified.
- [x] Reconciliation idempotency, atomicity, serialization, retries, and last-known-good behavior
  are specified.
- [x] Target failure is isolated from app deployment and unrelated targets.
- [x] Stale-session behavior after tool-set changes is bounded.
- [x] Failure semantics cover all major dependencies.

## Requirement Quality

- [x] No `[NEEDS CLARIFICATION]` markers remain.
- [x] Functional requirements are numbered and testable.
- [x] Success criteria are numbered and measurable.
- [x] Every P1 outcome has acceptance scenarios.
- [x] Assumptions and dependencies are explicit.
- [x] Future work is separated from MVP requirements.

## Verification Readiness

- [x] The constitution-required ADR is an explicit pre-implementation gate.
- [x] Unit/contract test expectations are defined.
- [x] Docker integration expectations are defined.
- [x] Authentik integration expectations are defined.
- [x] Disposable-VM end-to-end expectations are defined.
- [x] Agentgateway/Authenik proof-of-concept gates are explicit.
- [x] Planning handoff instructions identify required artifacts and unresolved validation work.

## Notes

- This specification intentionally includes fixed technical decisions because the user selected
  agentgateway and the MVP authentication approach before requesting the planning handoff.
- Exact route names, class/method names, agentgateway version/digest, and client callback matrix
  remain planning outputs.
- The largest proof risk is Authentik 2025.10 resource/audience behavior plus the lack of DCR. The
  plan must validate it; accepting broadly signed Authentik tokens is not an allowed workaround.
- All checklist items pass. The feature is ready for Spec Kit planning after the bounded proof-of-
  concept gates are scheduled.

## Re-validation 2026-12-16 (in-place revision for MCP Gateway 01)

Every item above was re-checked against the revised [spec.md](../spec.md),
[research.md](../research.md), [plan.md](../plan.md) and [contracts/](../contracts/README.md).
No marker changed state: each item is a property of the specification's completeness, and each
still holds after the revision. Items whose basis changed, though the mark did not:

- *Docker container and network topology*: now the `mcp` declared attachment to each enabled
  app's default network (owner decision 2), with the trust-boundary consequence and mandatory
  negative reach tests; the shared MCP network is struck.
- *MCP token fallback is separate from the Hola admin key*: still true; tokens are now checked by
  the Hola auth adapter (owner decision 1), and their hashes live in Hola state.
- *Upstream secret references, redaction, storage, and deletion rules*: now owner-only files per
  target (owner decision 4); the PoC exercised file-sourced credentials but not the owner-only
  modes (research.md §9).
- *Stale-session behavior after tool-set changes is bounded*: now by stateless gateway mode
  (SESS-6), because config changes are never notified — existing sessions are invalidated instead
  (SESS-4, PASS as a measurement) — and SDK clients do not reconnect (SESS-5 FAIL).
- *The constitution-required ADR is an explicit pre-implementation gate*: ADR 0004 §14 and the
  ADR 0008 MCP amendment are appended as PROPOSED, pending owner ratification.
- *Agentgateway/Authentik proof-of-concept gates are explicit*: now with recorded verdicts,
  including the eight gateway FAILs; none is described as passed.

The first Notes bullet's "agentgateway version/digest … remain planning outputs" is now answered
(v1.8.1, pinned by index digest; research.md Decision 5). Real-client compatibility remains
unproven (research.md §6) and the owner decisions still pending are listed in
[spec.md](../spec.md#owner-decisions-pending); neither is a checklist item, and neither is
marked as resolved here.
