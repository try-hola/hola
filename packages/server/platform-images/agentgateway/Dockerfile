# The agentgateway image pin (spec 002, MCP aggregation). THIS FILE IS NEVER BUILT.
#
# It is the server-side copy of the image reference the platform's `mcp-gateway`
# Compose service runs and that Hola's own `--validate-only` run of a candidate
# configuration uses (packages/server/src/services/core/mcp/gateway.ts): the gateway
# is only ever validated by the exact image that will load the file. It is a
# Dockerfile only because that is a format Dependabot reads
# (.github/dependabot.yml, the `agentgateway-gateway` entry), which bumps the tag
# and the digest together. The server imports this file as text and takes
# DEFAULT_AGENTGATEWAY_IMAGE from the FROM line below
# (packages/server/src/services/core/platform-images.ts).
#
# The same reference is written once more, in packages/compose/docker-compose.yml
# (`mcp-gateway`). packages/server/src/__tests__/services/mcp-gateway-pin.test.ts
# fails when the two differ, so a bump must edit both.
#
# Format, enforced when the server loads: exactly one instruction, a FROM of
# `ghcr.io/agentgateway/agentgateway:vX.Y.Z@sha256:<64 hex>`, where the digest is
# the multi-arch index digest. No stage name, no flags, no other instructions.
#
# Before merging a bump: the rendered configuration is a contract with this exact
# version (contracts/gateway-config.md) and a new release can change a key or a
# CEL variable. CI does not run the real image. Run
#   bun test ./src/__tests__/integration/mcp-gateway.it.ts
# from packages/server against a Docker daemon, and review the release notes.
FROM ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695
