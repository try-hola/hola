# PROPOSED constitution amendment — awaiting owner ratification

**Status**: Proposed by spec 012. NOT applied to `.specify/memory/constitution.md`. The owner ratifies (or rejects) it; until then the constitution text and this feature's behaviour disagree on how an app is reached, and ADR 0008 records why.

**Proposed version**: 2.1.0 → 2.2.0 (MINOR: a principle's mechanism changes, its intent — Traefik-only ingress — does not).

## Principle I — current text (excerpt)
> … reachability is by joining the app's ingress service to the external `hola` network …

## Principle I — proposed text (excerpt)
> Apps have no host ports. Traefik is the only ingress for app traffic. Each app runs on its own private network(s); the platform attaches Traefik to an app's default network, and attaches any other platform service only through a declared channel derived from the operator's consent or the app's declared auth mode (ADR 0008). App containers never join the platform's shared network. The opt-in private Tailscale companion (ADR 0007) remains the one permitted, platform-owned second path.

## ADR 0004 §5 note
"No app ever gets ambient reach into another app" was not true while apps shared `hola`; ADR 0008 is what makes it true.
