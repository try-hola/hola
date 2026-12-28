# The fixture MCP upstream of the `mcp` phase of bin/vm-qualify. Built on the VM with a
# context holding this file and the server's test fixture `upstream/server.mjs`.
FROM mirror.gcr.io/library/node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
COPY server.mjs /app/server.mjs
USER node
CMD ["node", "/app/server.mjs"]
