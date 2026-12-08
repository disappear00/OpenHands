# External ACP client setup

The relay is an explicit ACP client command wrapper. Configure an ACP client to
launch the relay command; the relay then launches the original Agent command and
forwards ACP JSON-RPC frames unchanged.

This is different from a native Pi, OpenCode, or other TUI history: native
clients that were not launched through this relay are not captured automatically.
The relay does not replace the native UI, authenticate on behalf of the Agent,
start the memory companion, or widen the source/session authorization.

Example command shape:

```text
node /absolute/path/OpenHandsMemory/src/acp/main.mjs \
  --command /absolute/path/to/agent \
  --args /absolute/path/to/agent-entrypoint.mjs
```

Use the companion's authorized source-specific credential and discovery files
only through the memory MCP configuration. Do not put a token in command-line
arguments or an ACP prompt. `loadSession`/resume is not treated as invented
history: replay is captured only when the ACP frames carry a stable identity.
Unsupported or unaligned replay creates an explicit capture gap instead.

The relay forwards stderr separately and keeps stdout protocol-only. Stopping
the ACP client cancels the relay-owned Agent process and flushes only bounded,
metadata-only capture reports; it does not kill unrelated Agent processes.
