# Agent Memory Monorepo Integration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Move the private memory companion into the OpenHands repository as a workspace package while preserving its independent local process, SQLite ownership, and MCP/ACP boundaries.

**Architecture:** Keep the current OpenHands checkout as the Monorepo root; add `packages/agent-memory` without prematurely moving the existing Canvas source tree. Canvas consumes the package through a workspace dependency and the dev launcher resolves the package entry from the workspace. The memory companion remains a separate child process and is not embedded into Canvas or exposed to Cloud.

**Tech Stack:** Node 24 ESM, npm workspaces, `node:sqlite`, official ACP/MCP SDKs, existing Vitest/node:test suites.

**Spec:** `docs/superpowers/specs/2026-12-08-unified-agent-memory-design.md`, Task 10 brief, and the approved Monorepo decision in the conversation.

## Global Constraints

- Do not import source files from the old sibling checkout into the OpenHands build.
- Do not publish an npm package during this migration; use `workspace:*` only.
- Keep the companion on `127.0.0.1`, with its own SQLite/state directory and process lifecycle.
- Canvas must not read the active backend host to locate memory; use the managed local discovery/owner path.
- Cloud and frontend-only modes must not advertise or route memory unless this launch actually started it.
- Preserve exact audited dependency versions and the current 124/124 companion test baseline.
- Do not touch the user’s existing unrelated untracked files.

## Review Focus

1. Workspace dependency resolution from a clean `npm ci` must not accidentally install a sibling path or publish-only package.
2. A failed package build or missing companion entry must degrade memory only, not stop Agent Server, Vite, or ingress.
3. `npm run dev -- --backend-only` and `--frontend-only` must not claim a memory endpoint that was not started.
4. The package boundary must preserve the companion’s credential ACL and prevent Canvas from receiving reader/admin tokens in agent launch payloads.
5. Moving files must preserve artificial fixtures, migration tests, docs, and the package’s standalone `node --test` command.

---

### Task 1: Workspace package boundary

**Files:**
- Create: `packages/agent-memory/package.json`, `packages/agent-memory/README.md`
- Copy: companion `src/**`, `test/**`, `docs/**`, `AGENTS.md`
- Modify: root `package.json`, root `package-lock.json`
- Test: `packages/agent-memory/test/workspace-boundary.test.mjs`

**Interfaces:**
- Produces package name `@openhands/agent-memory`, exports `.` and `./client`, and preserves `src/main.mjs`, `src/mcp/main.mjs`, and `src/acp/main.mjs` as executable entries.

- [ ] Copy only the committed companion files into `packages/agent-memory`; do not delete the old sibling checkout yet.
- [ ] Add exact workspace package metadata and root `workspaces: ["packages/agent-memory"]` without duplicating dependencies in Canvas.
- [ ] Write a failing boundary test for package exports, standalone test script, and absence of credentials in discovery exports.
- [ ] Run the boundary test and `npm install --package-lock-only --ignore-scripts`; verify the lock has one workspace package and no new registry versions.
- [ ] Run `npm --workspace @openhands/agent-memory test`; expect the copied 124/124 suite.
- [ ] Commit the workspace package boundary.

### Task 2: Canvas dependency and typed owner

**Files:**
- Modify: root `package.json`, root `package-lock.json`
- Modify: `src/api/memory-service/memory-service.api.ts`
- Create: `src/api/memory-service/memory-service.api.test.ts`
- Modify: `src/hooks/query/query-keys.ts` and memory hooks from Task 10

**Interfaces:**
- Consumes `@openhands/agent-memory` exports; produces `getMemoryServiceClient(): MemoryAdminClient` using the fixed local discovery/credential owner, independent of active backend selection.

- [ ] Write RED tests for backend switching not changing the memory endpoint, unavailable memory being distinct from Agent Server failure, and filter-specific query keys.
- [ ] Replace the Task 10 blocked placeholder with workspace-package imports; do not duplicate wire types or use raw sibling paths.
- [ ] Implement session-only admin token storage, pair/reset/logout cancellation, root query invalidation, and exact filter query keys.
- [ ] Run the focused Canvas API/query tests and typecheck.
- [ ] Commit typed Canvas integration.

### Task 3: Launcher/package path migration

**Files:**
- Modify: `scripts/memory-service.mjs`, `scripts/dev-with-automation.mjs`, `config/defaults.json`
- Modify: lifecycle tests and runtime-services tests
- Create: `packages/agent-memory/test/launcher-entry.test.mjs`

- [ ] Write RED tests proving the launcher resolves `packages/agent-memory/src/main.mjs`, preserves an explicit override, and keeps the old sibling path unused.
- [ ] Make the launcher derive the default entry from the workspace package path and keep `OH_MEMORY_ENTRY` as an explicit override.
- [ ] Verify disabled/backend-only/frontend-only/port-conflict behavior and discovery file ownership.
- [ ] Run focused lifecycle tests plus `npm run typecheck`; commit.

### Task 4: Clean-install and full verification

- [ ] Run root `npm ci --ignore-scripts` with the committed lock and confirm the workspace package is linked.
- [ ] Run `npm --workspace @openhands/agent-memory test` and root focused Canvas suites.
- [ ] Run the companion and Canvas production verification commands required by their repositories.
- [ ] Compare the old sibling repository’s final commit and the workspace package file list; report any deliberate differences.
- [ ] Only after all checks pass, document the old sibling checkout as archival; do not delete it without explicit approval.
- [ ] Commit verification/documentation changes.

