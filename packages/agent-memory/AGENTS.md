# Unified Agent Memory companion

- This is a private companion for the approved OpenHands unified-memory design.
- Do not change Agent Server/SDK contracts here. Use published ACP/MCP/OpenHands clients and protocol types.
- Support ACP by protocol capabilities, not agent brand. No Pi/OpenCode-specific plugins in the baseline.
- Node >=24, ESM .mjs implementation, declarations for the exported memory-owned client contract.
- Use test-driven development with node:test. Tests must exercise real behavior and HTTP/stdio boundaries.
- Exact-pin direct dependencies and audit every new third-party locked version's publication time (at least seven days old).
- Never collect personal Agent history, reveal credentials, publish, deploy, or configure user Agents without explicit permission.
- The memory service is the sole authoritative store; external bridges must not silently start it.
- Record source/session/scope authorization, replay segments, deletion tombstones and capture completeness explicitly.
- Current approved design and task plan are in the Canvas isolated worktree; execution ledger stays with that plan.
