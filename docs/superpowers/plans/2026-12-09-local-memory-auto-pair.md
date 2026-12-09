# Local Memory Auto-Pairing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make locally managed Canvas Memory queries available without manual browser pairing.

**Architecture:** The launcher exchanges the companion's one-time pairing code for an admin session token, passes that token only to the local Vite frontend, and the Memory page bootstraps the existing sessionStorage key. External and unmanaged services retain manual pairing.

**Tech Stack:** Node ESM launch scripts, Node HTTP, React/TypeScript, Vitest, node:test, Vite environment variables.

**Spec:** `docs/superpowers/specs/2026-12-09-local-memory-auto-pair-design.md`

## Global Constraints

- Keep Memory as the sole authoritative store.
- Do not remove authentication or expose the service beyond loopback.
- Do not persist the admin token to project files or SQLite.
- Do not change Agent Server, ACP, or MCP contracts.
- Preserve ordinary Canvas startup when Memory is unavailable.

## Review Focus

- Managed startup pairing failure must disable Memory cleanly without blocking Canvas — covered by launcher readiness behavior.
- A stale browser token must be replaced by the current managed session token — covered by `memory-session.test.ts`.
- Unmanaged/manual Memory configurations must not receive automatic token injection — covered by absent `adminToken` runtime behavior.
- Pairing metadata must remain private to the local frontend — covered by runtime env construction and no runtime-services exposure.
- The one-time pairing code must be consumed only after the service is ready — covered by launcher pairing test.

### Task 1: Managed companion pairing

**Files:**
- Modify: `scripts/memory-service.mjs`
- Modify: `scripts/dev-with-automation.mjs`
- Test: `scripts/memory-service.test.mjs`

- [x] Add failing coverage for forwarding pairing metadata and returning an admin token.
- [x] Implement local pairing through Node HTTP after the companion reports ready.
- [x] Forward the token only as `VITE_MEMORY_ADMIN_TOKEN` to the managed Vite process.
- [x] Run node tests, lint, and typecheck.

### Task 2: Frontend session bootstrap

**Files:**
- Modify: `src/api/memory-service/memory-service.api.ts`
- Modify: `src/components/features/memory/memory-page.tsx`
- Test: `src/api/memory-service/memory-session.test.ts`

- [x] Add failing coverage for storing a managed token and preserving an existing token.
- [x] Implement a small sessionStorage bootstrap helper and call it before Memory queries run.
- [x] Run focused Vitest and typecheck.

### Task 3: Live acceptance

**Files:**
- No product files.

- [x] Restart the managed local stack with `OH_MEMORY_ENABLED=true`.
- [x] Verify the Memory route is registered and the pairing code is consumed into a credential token.
- [x] Verify the Memory health endpoint and focused suites.
