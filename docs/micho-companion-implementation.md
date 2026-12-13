# Micho companion implementation

The newer personality/relationship work is documented in
[`micho-personality-model.md`](micho-personality-model.md). This file records the
earlier checkpoint and its limitations; its live results do not verify the newer
dynamic-timing implementation.

## Agreed product boundaries

- One persistent direct-chat conversation per local Memory binding. Opening another Micho-profile conversation must not silently replace it. Only an explicit clear/delete may release the binding.
- Reuse Memory's confirmed long-term memories, history search, source/session/scope authorization, credentials and MCP. Enabling Micho requires Memory; it does not broaden existing collection/read grants.
- Use the existing CodeActAgent/Agent Server condenser for older direct-chat turns and tool results. Keep original events; do not build a second prompt/history engine in Canvas. Retrieval is bounded and on demand, not an ever-growing prompt injection.
- Other agents finish their main answer first. Micho's supplemental response is a Memory-owned object anchored to that answer, not an SDK event. Cross-agent tasks run in isolated contexts and never enter the direct Micho transcript or the main agent's context.
- Model output is evidence, not permission to contact. Consent, source grants, time, frequency, expiry, feedback and duplicate checks stay outside the model.
- Reuse the selected Micho LLM through the published Agent Server client. No new cloud credentials, model dependencies, automatic personal-history collection or psychiatric diagnosis.

## Delivery and verification ledger

Implemented the bounded direct-chat profile preset and stable binding, existing platform-memory enablement, contextual CodeActAgent analysis in isolated execution conversations, local-time/date and feedback projections, independent inline responses, two bounded MCP queries, HTTP/client contracts, feedback and source-evidence retraction, and static/Electron Memory bootstrap.

Unit/HTTP/stdio tests are regression evidence, not proof of a live LLM or Canvas workflow. Live evidence must name the backend/model and use isolated state/ports, never personal history.

Verification so far:

- `npm test --workspace=@openhands/agent-memory`: 158 passed, 0 failed, including HTTP/stdio boundaries, feedback, settings/source changes during analysis and old-history/date-range retrieval.
- Targeted Vitest covering settings, Memory bootstrap, static server, message placement, binding, profile and API guards: 211 passed across 10 files.
- `npm run typecheck`, `npm run build`, `npm run build:lib`: passed.
- Changed TypeScript/frontend and tracked launcher ESLint: no errors; only existing virtualization/inline-style warnings in `messages.tsx`. The repository's typed ESLint project does not include the Memory `.mjs` package or new E2E `.mjs` launcher; these are checked by Node syntax, Prettier, package tests and the real stack run, not reported as typed-lint passes.
- Translation completeness: full locale coverage.
- **Live check passed on 2026-12-12:** `npm run test:e2e:micho`, Agent Server 1.66.0, Automation 1.39.0, real Memory and static Canvas, using the user's authorized current Azure `gpt-5.6-luna` configuration. One test passed; its body took 55.9 seconds. It drove consent controls, created a direct chat with the SDK condenser, sent a real direct-chat message, collected a general-agent exchange, generated a separate contextual note, followed its link to the same direct chat, checked the direct transcript for retained user content and absence of cross-agent/internal task content, and reloaded successfully. The PostHog guard recorded zero requests; static telemetry is hard-disabled at runtime, not merely through a build-time environment variable.
- The companion smoke writes synthetic-only screenshots to the disposable `test-results-micho-live/` directory. Its earlier screenshots were cleared while debugging the subsequent threshold check; the threshold check now has its own output directory so it cannot erase future companion screenshots.
- Earlier live runs exposed DeepSeek insufficient balance, an invalid internal tag under the SDK's lowercase/alphanumeric grammar, policy suppression when the user asked for a checklist only, and static telemetry initialization. The tag and test isolation were corrected without relaxing emotion policy or the zero-telemetry assertion.
- **Real threshold check passed:** `npm run test:e2e:micho:condensation` (46.6 seconds for the test body). Above 80 view events, 42 old events were replaced by a real LLM summary; the final model request contained 37 of the 79 original messages and 3629 input tokens. A separate 6-message / 240408-character history triggered token-based condensation below the event-count threshold, removed 5 originals from the view and produced a final request of **6997 tokens**, below 12000. Every original message remained available byte-for-byte through canonical event GETs. Both cases had **zero** partial fixture writes. The check never calls the explicit `/condense` endpoint and never scripts an LLM response.
- **Full baseline comparison completed:** unchanged HEAD `da01f41872076d863fa924880e61309517f0da92` had **8016 passed / 54 failed**; current code had **8020 passed / 56 failed**, with the same 58 skipped / 6 todo. All 54 baseline failures match current failures by file and test name. The 2 additional failures were unchanged Electron packaging tests exceeding 30 seconds under full-suite load; their entire file passed **9/9** when rerun in isolation without any timeout or assertion changes. The full suite remains red; a passing isolated rerun is not a full-suite pass.
- Five reproducible regressions caused by the compatibility-floor change were fixed: successful-backend fixtures still reported 1.63.1, and the production-visible MSW server was likewise below the new floor. The affected three files went from **33/33 passing in HEAD**, to **28 passed / 5 failed before the fix**, to **33/33 passing after the fix**. MSW now advertises the released version from `config/defaults.json`; the catalog test validates it with the real public compatibility guard rather than snapshotting a stale version.
- Final focused checks: **85/85** across those three files and compatibility tests; typecheck, normal application build and mock build passed. A real system-Chrome check of the static mock build confirmed an active service worker, mock server version **1.66.0**, **zero page errors**, and **zero analytics requests**. The normal application build was restored afterward.
- The authenticated observer rerun also passed (45.5-second test body): final event-pressure input was 3526 tokens and token-pressure input was 6997. It rejected an unauthenticated request before any provider call and gave the isolated Agent Server only a per-run forwarding key, not the user's real Azure key. Unlike the earlier clean run, this rerun observed **one** SDK Windows partial write during fixture preparation; a canonical GET verified that complete message before proceeding, with no POST retry. Every original was then rechecked after condensation. This is recorded in the latest artifact and is not claimed as a fix for the SDK write failure.
- The earlier 8013/62 result was superseded by paired full reruns with pinned npm and identical worker limits; historical timing-only deltas were not silently called baseline failures. Full `npm run lint` still has CRLF/unused-import and project-coverage failures. Focused lint and typecheck are separate passing checks, not a claim that global lint is green.

To repeat live verification, build with `npm run build`, then run `npm run test:e2e:micho`. Supply a working model/key/base URL via `MICHO_LIVE_LLM_KEY`, `MICHO_LIVE_MODEL`, and `MICHO_LIVE_LLM_URL`, or `MICHO_LIVE_PROFILE_FILE` pointing at an owner-only private JSON file containing an already-authorized LLM configuration. Use `CONTROL_OPENHANDS_BROWSER` for a system Chromium when needed. Do not print or commit that file; remove the temporary copy after testing. The test does not alter the user's existing stack, active profile or chat history. Do not replace the real LLM with a scripted response and call it live evidence.

Usage: enable emotional analysis (also enables existing platform persistent memory), opt into contextual model analysis and proactive contact, opt into inline notes, then open Micho once. Reopening uses the stored direct-chat destination. Other-agent notes stay in that other conversation; retrieve them through `micho_search_companion_events` or the bounded overview tool.

Limits: the first model provider is the user's configured CodeActAgent LLM, not a new trained local classifier. Each isolated job has a $0.25 server-side run budget and bounded inputs/results. Keywords remain the legacy-care fallback; failed inline model jobs do not fabricate a note. No new dependency or Agent Server contract is introduced. The preset applies to new direct chats; existing server conversations keep their existing condenser behavior. The threshold test seeds synthetic history via real message APIs rather than paying for 79 historical LLM turns; subsequent summaries and answers are genuinely model-generated. Threshold enforcement and raw-event preservation are verified, but summary accuracy over months of real interaction, emotion accuracy, clinical safety, live Cloud/ACP, and installed Electron packaging are not established. SDK 1.66 Windows atomic-replace errors were observed in unsuccessful fixture runs and are not fixed in Canvas. Legacy proactive-care ACK/idempotency behavior was not redesigned by this change.

## Compatibility

Agent Server and TypeScript client are pinned to 1.66.0; Canvas's compatibility floor is raised to 1.66.0 for the profile-resolution/launch behavior used here. Existing profile condenser, create/get/final-response/delete and event search contracts are reused. Memory-owned HTTP/MCP additions do not change SDK wire events.

### Existing-bound-chat upgrade: blocked on the SDK contract

The existing-binding branch in `src/hooks/mutation/use-open-micho.ts` reads and resumes the original conversation; it does **not** upgrade its condenser. Updating Micho's Agent Profile affects future launches only. Do not interpret the new-conversation threshold tests as evidence that older bound chats gained the preset.

Read-only verification against the running Agent Server at `http://127.0.0.1:18000/openapi.json` reported version **1.66.0** and `UpdateConversationRequest` fields **`title`, `tags`, `max_budget_per_run`** only. No conversation condenser-update route or request model was advertised. `/condense` executes the existing condenser once; it neither installs one on a no-op conversation nor changes its persistent limits. The installed SDK's `_condenser_for_switched_llm` likewise copies only the condenser's LLM when switching models, preserving its existing size/token/keep-first settings.

The latest published `@openhands/typescript-client` **1.68.0** (published 2026-12-10) was inspected without installing or changing dependencies: its `ConversationClient` still has no condenser-update method, and `UpdateConversationRequest` still has only those three metadata/budget fields. A blind version bump is not an upgrade path.

This requires a separate, authorized change in `OpenHands/software-agent-sdk`: add a canonical in-place condenser-settings operation and its typed client method. The server must reuse the current agent's LLM privately, apply changes under its existing state lock, persist them across reload/restart, remain idempotent, and preserve conversation ID, active branch, original events, agent persona/tools and Memory binding. Canvas can then call the released method when a bound conversation has legacy settings, with tests covering legacy summarizing/no-op condensers and a real server reload plus automatic threshold crossing. Do not rebuild/fork the direct chat, patch `base_state.json`, add an unofficial endpoint in Canvas, or present a one-off manual condensation as a persistent upgrade.

No existing user conversation, running service or dependency was modified by this contract investigation. Existing-bound-chat upgrade remains **unimplemented and unverified**, pending permission and a local SDK repository path.

## Reproducible regression evidence

Both full runs used Windows, Node 24.20.0, npm 11.12.1, the committed lockfile and `--maxWorkers=4`. The baseline had its own worktree and `npm ci --ignore-scripts` installation, not a junction to the changed workspace package. No tracked baseline source or lockfile was changed.

```powershell
npx --yes --package=npm@11.12.1 npm test -- --maxWorkers=4 --reporter=json --outputFile=<report.json>
npx vitest run __tests__/scripts/electron-builder-config.test.ts --maxWorkers=1
npx vitest run __tests__/root.test.tsx __tests__/components/backends/backend-form-modal.test.tsx __tests__/api/mock-settings-catalog.test.ts
```

Full machine-readable reports are under `C:\Users\HP\AppData\Local\Temp\opencode\`: `micho-baseline-full.json`, `micho-current-full.json`, `micho-regression-comparison.json`, `micho-floor-baseline.json`, `micho-floor-current.json` (before the fix), and `micho-electron-isolated-current.json`. The comparison records every matching failed test name, not merely matching totals. The Electron source, test file and lockfile had no diff; its two timed-out cases took 32.7 seconds under full load, versus 15.1 seconds when isolated.

| Existing failing test owner                                              | Matched failures |
| ------------------------------------------------------------------------ | ---------------: |
| `src/constants/acp-providers.test.ts`                                    |                1 |
| `__tests__/api/use-create-conversation-metadata.test.ts`                 |                4 |
| `__tests__/hooks/use-active-agent-profile.test.tsx`                      |                1 |
| `__tests__/scripts/docker-automation-kv-secret.test.ts`                  |               18 |
| `__tests__/scripts/docker-browser-tools.test.ts`                         |                2 |
| `__tests__/scripts/docker-entrypoint-agent-server-liveness.test.ts`      |               10 |
| `__tests__/scripts/docker-log-level.test.ts`                             |                8 |
| `__tests__/scripts/docker-runtime-packages.test.ts`                      |                1 |
| `__tests__/scripts/docker-session-key-policy.test.ts`                    |                1 |
| `__tests__/tools/automation-form-tool.test.ts`                           |                1 |
| `__tests__/tools/launch-child-conversation-tool.test.ts`                 |                1 |
| `__tests__/api/agent-profiles-service/profile-field-support.test.ts`     |                5 |
| `__tests__/components/features/command-menu/command-menu-items.test.tsx` |                1 |
| **Total**                                                                |           **54** |

Fresh real threshold evidence is `test-results-micho-condensation/micho-condensation-Micho-a-ae6e3-t-deleting-original-history/real-condensation-evidence.json`, alongside `real-llm-request-metrics.json`. These contain only whitelisted synthetic counts, event/response IDs and token usage, never model credentials or personal chat.

## Current host model diagnostic: unresolved

Read-only checks on 2026-12-12 found that the active `gpt-5.6-luna-azure` profile and the failed conversation both use the same `gpt-5.6-luna` model and Azure `/openai/v1` base URL. The explicit title-profile preference is unset. The current work does not change the core profile-selection/title-selection functions, the SDK/Agent Server pins (1.66.0), or LiteLLM (1.108.21). The focused title and conversation-launch tests passed **30/30**.

The running Agent Server repeatedly rejected a current-profile preflight with an API error containing `Virtual Network/Firewall`, including an encrypted-profile round trip. On the same machine, direct Azure Responses requests returned HTTP 200. A new Python process using the running server's installed SDK/LiteLLM and the same authorized configuration also succeeded, sending `/openai/v1/responses` without query parameters. These probes used synthetic short prompts, did not save profiles or send chat messages, and emitted no credentials. Temporary diagnostic scripts were removed.

The Agent Server uses this computer's network; a distinct proxy, egress IP, DNS route, or connection cache has **not** been demonstrated. The contrast narrows the investigation to the existing process's request construction, initialization/environment, or shared-client state, but does not establish a root cause or a fix. No model configuration, firewall, existing conversation, or running service was changed during diagnosis. A new restart-and-retest needs separate user permission. This checkpoint commit is not a claim that the current host's model error or the existing-bound-chat upgrade is fixed.

## Required acceptance checks

1. Direct chat resumes the stored binding without replacing or deleting history.
2. Older context is condensed by the existing Agent Server mechanism; raw history remains retrievable through bounded Memory MCP tools.
3. Completed general-agent answers can receive independent supplements; no supplement or internal task appears in Micho direct chat.
4. Structured emotional analysis considers current exchange, confirmed memory, feedback, temporal context and explicitly configured dates. Keywords remain a fallback, never a disguised model result.
5. Disabling analysis/contact or revoking/deleting source evidence prevents generation/publication/retrieval as appropriate. Replay does not produce new contact.
6. Tests cover storage persistence, authorization, stale evidence, duplicate/retry behavior, HTTP/MCP boundaries and UI placement.
