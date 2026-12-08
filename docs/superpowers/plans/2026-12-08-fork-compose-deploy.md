# Fork Compose deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Automatically deploy healthy builds of the fork after merges to `main`.

**Architecture:** The fork workflow tests and builds on a GitHub-hosted runner, publishes a SHA-tagged image, and sends its digest and Compose definition to a pinned SSH endpoint. The deployment script serializes updates and retains the last healthy configuration.

**Tech Stack:** GitHub Actions, GHCR, OpenSSH, Bash, Docker Compose v2.

**Spec:** [Deployment design](../specs/2026-12-08-fork-compose-deploy-design.md)

## Global Constraints

- Keep the production HTTP port bound to server loopback; use a persistent named volume.
- Keep SSH credentials in the GitHub production environment and reuse the repository's Docker build helper.
- Preserve the upstream workflows for sync; make the fork workflow independent of their release tokens.

## Review Focus

- Pull failure leaves the running service alone.
- An unhealthy first build stops without deleting saved data.
- An unhealthy update restores the last healthy image and its Compose file.
- A subsequent run reconciles an interrupted deployment and skips stale commits.
- PR builds never receive registry write access or deployment credentials.

### Task 1: Compose and server deployment

- [x] Test first deployment, pull failure, unhealthy initial deployment, and rollback through `deploy/compose/test-deploy.sh`.
- [x] Implement `deploy/compose/deploy.sh IMAGE_DIGEST COMPOSE_BASE64 COMMIT_SHA` and validate `deploy/compose/compose.yml` with `docker compose config`.

### Task 2: Fork workflow and setup

- [x] Implement `.github/workflows/fork-compose-deploy.yml` with PR checks, main-only publish, and the production deploy job.
- [x] Document first-time secrets, registry access, tunnel, and rollback limits in `deploy/compose/README.md`.
- [x] Validate the workflow and rerun the deployment tests.
