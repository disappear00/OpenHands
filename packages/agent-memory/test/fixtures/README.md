# Artificial protocol fixtures

Fixtures are hand-authored, not exported from personal Pi/OpenCode/OpenHands histories.

Baseline protocol: stable ACP v1 from @agentclientprotocol/sdk 2.12.0.

Coverage required by the implementation plan:

- Unknown provider name and stdio-only MCP capability.
- No loadSession; resume response without invented replay.
- Identical user text in different turns and different sources sharing a native session ID.
- Visible user/agent text chunks with and without messageId; thought/tool payloads excluded.
- Interleaved client→agent and agent→client request IDs, fs and terminal callbacks, cancellation and unknown metadata.
- Replay epoch/segment boundaries and a missing-history capture gap.

New fixture packets must be valid against the frozen published schema and used to exercise consumer behavior, not checked through literal file-content snapshots. Test-only fake Agents belong here, never in production modules.

`legacy-v1.sqlite` is an artificial migration fixture generated using schema-v1 store behavior (Task 2) and the hand-authored sample source/batch. It contains only the string “旧版人工测试记忆”, not exported user history. Keep it immutable so migration tests exercise an actual old database rather than current-schema reconstruction.

`legacy-v2.sqlite` was generated with the committed Task 3 store at `59d1888`, using artificial source/history and a capture lease. It contains “schema-v2 artificial history”, no personal data. Keep it immutable for the memory-schema migration test.
