# Unified memory contract baseline — Task 0

Status: Task 0 static/released contract baseline recorded. Artificial ACP initialize/new-session MCP configuration and real MCP SDK tool dispatch passed an in-process probe; this is not a live Agent/model or stdio subprocess acceptance run. Product implementations and full runtime acceptance remain pending.

## User-approved environment

- User launches OpenHands with `npm run dev` on the local machine.
- Canvas 1.49.0, default Agent Server/SDK 1.66.0, supported floor 1.63.1.
- Actual Node v24.20.0 satisfies >=24; do not change repository pin 24.22.1.
- Use npm 11.12.1 via npm exec, not global npm 11.19.0.
- Companion is a new private repository at D:\System\Desktop\Learning\OpenHandsMemory, with no publication/deployment authorization.

## Protocol imports and baseline

- ACP SDK exact 2.12.0: import from `@agentclientprotocol/sdk` (stable ACP v1), not experimental/v2 or unstable.
- Public exports inspected: `AnyMessage`, `ndJsonStream`, `agent`, `client`, `methods`, `PROTOCOL_VERSION=1`, `McpServerStdio`, `SessionUpdate`, and `SessionNotification`.
- JSON-RPC framing is newline-delimited UTF-8 JSON, no batches; stdout is protocol-only.
- `session/new.mcpServers` carries stdio `{name,command,args,env:[{name,value}]}`. The executable path is absolute on the Agent host.
- MCP stdio is the protocol-wide baseline; HTTP/SSE optional capability negotiation is not required for memory.
- `loadSession` is optional, and `session/resume` must not be treated as history replay. No implicit reload of another client's session.
- `ContentChunk.messageId` is optional; unknown native identity must remain a capture identity. Agent thought/tool payloads are excluded from history.
- MCP SDK exact 1.32.2: imports `@modelcontextprotocol/sdk/server/mcp.js`, `/server/stdio.js`, `/client/index.js`, `/client/stdio.js`, `/types.js`.
- SDK MCP revisions: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07. Use SDK negotiation, not a hardcoded assumption of the peer's newest revision.

## Agent Server producer and consumer evidence

- Read published openhands-sdk wheels 1.66.0 and 1.63.1, without installing Python dependencies or running an Agent.
- Both producer versions contain `_mcp_config_to_acp_servers`: enabled stdio MCP entries preserve command, args and env; remote transports are capability-gated.
- Both versions pass the resulting MCP list to new_session and load_session.
- MessageEvent exposes `llm_message.content`; collect only role=user/assistant text blocks. Do not collect reasoning_content, thinking blocks, extended_context or tool results.
- Published @openhands/typescript-client 1.66.0 exposes ConversationClient.searchConversations/searchEvents and canonical MCPConfig/StdioMCPServer.
- AgentLaunchAdditions 1.66.0 does NOT contain a per-launch mcp_config override. Do not invent one in Canvas.
- Existing profile resolution uses mcp_server_refs against the user's named MCP catalog. Use the existing settings/profile selection path and preserve its allowlist; do not bypass profile selection to force memory into every conversation.
- Memory access is generic for any ACP Agent that is authorized and selects the entry; no provider-name conditional is needed.
- New conversations receive memory; existing sessions require a verified existing add-MCP path or explicit user reload/recreation. Hot injection is not universally promised.
- No new Agent Server field is required by the baseline approach. If later actual tests uncover a required endpoint/behavior outside the supported floor, pause Canvas consumption and follow SDK→published client→compatibility-floor release order.

## Exact dependency publication evidence

All timestamps are registry publication times; audit cutoff 2026-12-01T00:00:00Z (conservative seven-day cutoff).

| Artifact | Selected version | Publication |
|---|---|---|
| npm tool | 11.12.1 | 2026-03-26T18:43:54.511Z |
| @agentclientprotocol/sdk | 2.12.0 | 2026-11-24T15:20:41.767Z |
| @modelcontextprotocol/sdk | 1.32.2 | 2026-10-23T18:11:38.362Z |
| @openhands/typescript-client | 1.66.0 | 2026-12-02T14:42:47.388Z — existing named first-party package, not a third-party blanket exemption |
| @openrouter/sdk override | 1.5.149 | 2026-11-30T23:07:45.528Z |
| hono override | 4.13.23 | 2026-11-26T21:23:43.162Z |
| jose override | 6.2.19 | 2026-11-30T18:06:07.075Z |

The scratch closure contained 99 artifacts; all exact versions were audited with npm registry time metadata, no missing publication evidence and no under-age third-party versions after narrow older-version overrides. Audit file is retained in the Canvas plan workspace, not published with user data. Copy the audited lock, never re-resolve it unconstrained during installation.

Registry sources: https://registry.npmjs.org/npm, https://registry.npmjs.org/@agentclientprotocol/sdk, https://registry.npmjs.org/@modelcontextprotocol/sdk, and per-package `time` metadata for all locked artifacts.

## Known preexisting test baseline

Before product implementation, isolated `__tests__/root.test.tsx --maxWorkers=1` failed 20 of 33 tests (first-run/auth/recovery, first case timeout and subsequent empty DOM). User explicitly authorized recording the failures and proceeding with scoped memory development. These are not waived verification gates or authorization to change unrelated UI.

Full baseline rerun is pending its background completion report; do not claim the whole suite passes.

## Contract characterization result

`check-contracts.mjs` in the Canvas plan's isolated dependency probe completed with exit 0 using the audited dependency closure. An unknown-name artificial ACP app accepted new-session stdio MCP configuration with loadSession=false; a real MCP SDK client invoked an artificial echo tool over its linked transport. Protocol framing/real stdio subprocess integration is tested by Task 4/7, not claimed here.
