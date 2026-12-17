# MCP Gateway 01 PoC fixture image: upstream MCP servers + the test driver.
# run.sh stages this directory plus `npm ci` output (pure-JS deps, lockfile-pinned) into a
# build context outside the repo, so the image build itself needs no network access.
# Base pinned by digest (identical digest on docker.io and mirror.gcr.io; node v22.24.0).
ARG NODE_IMAGE=mirror.gcr.io/library/node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json package-lock.json ./
COPY node_modules ./node_modules
COPY *.mjs ./
RUN mkdir -p /logs && chown node:node /logs
USER node
ENV NODE_ENV=production
CMD ["node", "/app/upstream.mjs"]
