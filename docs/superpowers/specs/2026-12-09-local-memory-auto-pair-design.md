# Local Memory Auto-Pairing

## Intent

When the Canvas launcher owns a local memory companion, the local Canvas UI
should be able to query that companion without asking the user to copy a
pairing code or token. The memory service remains authenticated and unchanged
for external clients.

## Goals

- Automatically establish a session-scoped admin token for the managed local
  Canvas instance.
- Keep the token out of project files, SQLite, URLs, and remote/Cloud flows.
- Preserve the existing pairing/authentication boundary for direct clients.
- Make the Memory page query immediately after startup.
- Keep startup failure non-fatal: ordinary Canvas remains usable if memory is
  unavailable.

## Non-goals

- Removing Memory authentication.
- Making the memory HTTP service publicly reachable.
- Auto-pairing unmanaged or remote memory services.
- Changing Agent Server or ACP contracts.

## Approaches

1. **Launcher-issued session token injected into the managed frontend
   runtime (selected).** The launcher pairs the companion with its pairing code,
   passes the resulting token only through the local runtime configuration, and
   the frontend stores it in sessionStorage. This matches the existing local
   ownership model and requires no new API endpoint.
2. Add an unauthenticated local pairing endpoint. This is simpler but weakens
   the service boundary and lets any local page mutate memory.
3. Add a visible one-click pairing flow. This preserves the boundary but keeps
   unnecessary user interaction in the managed single-user path.

## Design

The managed memory launcher pairs after the companion reports ready. It keeps
the token in process memory and attaches it to the runtime-services metadata
used by the local frontend. The frontend has one owner for the durable browser
session token: a small bootstrap hook reads the managed runtime value and writes
`openhands-memory-admin-token` on each managed page load. Replacing an older
token handles a changed local state directory or a companion restart with fresh
credentials. The token is cleared naturally with the browser session and is
never persisted to disk by Canvas.

The runtime metadata omits the token unless memory was started by the local
managed launcher. Static, Cloud, and externally configured memory paths retain
manual pairing behavior.

## Verification

- Unit test launcher pairing and runtime metadata propagation.
- Unit test frontend bootstrap behavior without mirroring token state into a
  React store.
- Start the real local stack, verify `/api/agent-memory/v1/healthz`, and verify
  Memory queries run without manual browser pairing.
