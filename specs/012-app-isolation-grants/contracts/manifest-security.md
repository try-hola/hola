# Manifest contract: `security.elevated` (bundle manifest.json)

```json
"security": {
  "elevated": [
    { "type": "privileged", "services": ["gitea-runner"], "reason": "Runs the Actions runner's own Docker daemon (docker-in-docker); Hola does not hand apps the host Docker socket." },
    { "type": "allow-privilege-escalation", "services": ["webtop"], "reason": "…" }
  ]
}
```

- `type`: `allow-privilege-escalation` | `privileged`. Unknown types are dropped by the server (forward compatibility), so an unknown type grants nothing.
- `reason`: required, non-empty.
- `services`: required and non-empty for `privileged`; optional for `allow-privilege-escalation` (default: the ingress service). Every name must be a service in the bundle's compose.
- A compose service with `privileged: true` that is not listed under a `privileged` entry is a validation error (`PRIVILEGED_UNDECLARED`).
- Each (type, service) pair is consented separately by the operator (`elevatedConsents: ["privileged:gitea-runner"]`).

Host impact shown before consent (`ELEVATED_IMPACT`):
- `privileged`: "Runs with every Linux capability and all host devices, and can mount host filesystems. A process in this container can take over the host. Grant only to apps you trust as much as the host itself."
- `allow-privilege-escalation`: "Lets processes inside the container gain more privileges (for example with sudo or setuid programs). Inside the container that is root."
