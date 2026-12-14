## Deployment Configuration

`config/defaults.json` is a shared runtime contract, not just version metadata.
Version-only edits must preserve its Python request, image/package names, ports,
state/editor paths, MARS configuration and telemetry defaults. Keep the existing
launcher and telemetry consumer suites passing when updating this file.

Supported deployment environment variables:

- `VITE_BACKEND_BASE_URL` — Agent Server base URL.
- `VITE_SESSION_API_KEY` — optional session authentication.
- `VITE_WORKING_DIR` — default workspace path sent when starting conversations.
- `VITE_ENABLE_BROWSER_TOOLS=false` — start the agent-server with the browser tool set off (`OH_ENABLE_BROWSER=false`).
- `VITE_BASE_PATH` — serve the SPA under a subpath such as `/canvas`; pair it with `scripts/static-server.mjs --base-path` at runtime.
- `MARS_WEB=1` — opt in to the experimental DigitalOcean web bridge. Keep it off by default until the integration is ready; session-key authentication is a separate requirement. Static children and Electron keep their bridge disabled so the web ingress is the only owner.

GitHub automation includes `.github/workflows/ci.yml` for `npm ci`, `npm test`, and `npm run build`, plus `.github/dependabot.yml` with weekly npm and GitHub Actions updates gated by a seven-day cooldown.

## Runtime Services in Dev Stacks

- Managed Micho work is model-only: the leased message-change consumer runs a
  serialized personality worker. Its timer retries only previously triggered
  pending actions, never creating/sending public chats or initiating contact on
  expiry. Card chats are created only by the authenticated user-click API using
  the managed server client and shutdown signal. Without a configured model it
  never falls back to keyword contact. Parent shutdown aborts and drains work.
  New Micho internal/card sessions choose a working directory within that source's
  approved roots, falling back only to an approved root rather than arbitrary
  captured metadata. Do not grant filesystem access through historical text.
  A short internal assessment already has bounded source/context input: disable
  its condenser so primary evidence is not summarized away and fixed system/MCP
  tokens cannot cause a repeated-condensation loop. Do not disable the bound
  chat's long-history condenser. Run the message consumer, pending-action retry
  and direct outbox serially with independent failure boundaries; an unrelated
  grading error must not starve an already published action's delivery.

- Micho's 30-minute persona-action policy has no initial cooldown. After expiry,
  the next complete user question to a general Agent requires a fresh, nonempty,
  evidence-validated model action card, then another
  future cooldown; a model `none` result retries instead of silently succeeding.
  Direct Micho exchanges may shorten or extend cooling, bounded to 30 minutes.
  Initial history, replayed and disabled-era messages cannot bootstrap contact.
  Do not classify every session's first message as initial history: persist the
  source observation boundary in its reconciliation cursor. An authorized session
  created after that boundary can have a live first question, including after
  cooldown; require known creation/event times and reject pre-creation history.
  Persist an observation boundary for a confirmed empty session as well. Source
  startup and legacy cursors stay conservative; never rewrite old ingestion
  provenance or warm up a new chat to make its first question eligible. Every action
   retains its card. Only a user click opens a new ordinary Micho session with the
   same public text through the capability-gated AssistantMessage command and
   run=false. Retrying a click recovers the same persisted conversation ID. Do not
  send care/user envelopes or start another direct model run. Recheck source
   grants, consent, role identity and stable target profile before dispatch. Failure
  preserves the card and same UUID; consent revocation cancels unsent delivery.
  Proactive input has no general-answer field or assistant history, and no MCP
  tool access that could fetch the concurrent answer. The bounded approved memory
  context is supplied by the controller. Direct relationship grading retains
  its own Micho answer and Memory MCP. User capture completion is promoted once
  without marking the general Agent's turn complete. Retired supplementary
  records are not created, read, or rewritten; no general-chat notes are generated.
  Provider retries use 15 seconds, 30 seconds, then five minutes without
  inventing contact. No keyword response fallback is allowed.
  The analyzer selects its task from a fixed controller allow-list and puts that
  control value in system context, not user data. Literal evidence candidates
  are bounded contiguous excerpts of the real current user message; the model
  still selects quotes and the worker validates the unchanged original text.
  Prefer model-selected relative `cooldownMinutes`; Memory computes the deadline
  from its own clock, supports sub-minute requests and enforces the 30-minute cap.
  Keep emotion-confidence scoring separate from a valid grounded duration, and
  preserve initial readiness/existing cooling for unconfirmed assessments.
  Never fill in missing model evidence or expose private output in diagnostics;
  log only failure field names/types.
  The private model protocol may select `evidenceCandidateIds` from the current
  quote table. Resolve only model-selected known IDs to their original text;
  reject absent/empty/unknown selections instead of inventing evidence. The
  worker still validates resolved quotes against the current authorized message.
  Direct assessments while proactive contact is off must not seed cooling for
  the later opt-in.
  Explicit unquoted direct-chat cooldown commands are user settings, not model
  assessments: record a distinct `cooldown` event before grading, revalidate its
  source at the store writer, and never let a grading failure/retry overwrite or
  renew it. Quotation, other agents and disabled contact do not activate it.
  A same-ID binding reopen is idempotent and must not refresh binding.updatedAt
  or invalidate in-flight work; actual hydration/adoption still changes ownership.

- Managed Memory collectors must not permanently stop after an unsupported read:
  a catalogued Agent Server conversation can briefly return 404 during startup.
  Keep the committed cursor and retry after a bounded 30-second backoff. Wire
  the collector's transient status into `/sources`; errors must not be hidden
  behind lease-derived completeness. Recovery clears runtime errors, not capture
  gaps or uncertainty. This retry changes neither source approval nor the rule
  that initial/backfilled history cannot trigger proactive care.

- Private stacks that launch their own local Agent Server enable conversation
  capture across workspace directories. The source still enforces session and
  scope approval. Keep approved roots for choosing directories for internal and
  card sessions. Treat previously out-of-scope history as backfill, not live input.

- Managed Memory uses the same frontend bootstrap values in Vite and static/Electron modes. Static children receive `OH_CANVAS_MEMORY_RUNTIME_CONFIG` only when the hosting key policy permits authenticated local HTML; the static server safely serializes it into `__AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__` before frontend module evaluation. Public and Cloud-locked documents must not expose the Memory admin token. The injected document is `no-store`; normal assets contain no credential. Memory routes remain owned by the existing longest-prefix proxy and loopback service.

- A locally launched Agent Server may publish offset-less event timestamps in
  its host's wall clock. The launcher passes that known IANA zone to the managed
  Memory companion as `--agent-server-time-zone`; it must not assume the host
  zone for a separately managed/tunneled server. The companion stores this as
  `SourceConfig.eventTimeZone`, keeps UTC reconciliation watermarks, and uses the
  source clock for filters only after observing naive-clock events. Missing or
  ambiguous timezone evidence remains unknown; initial/backfilled history still
  must not trigger proactive care.

- When the agent-canvas dev launchers (`npm run dev` / `dev:static` / the published `agent-canvas` binary) start a stack with ingress/static-server, the backend-facing server appends runtime service metadata to `/server_info` as the optional `runtime_services` field. The frontend reads that backend-provided value when creating conversations and forwards it as `AgentContext.system_message_suffix` on `POST /api/conversations`, so conversations land with a `<RUNTIME_SERVICES>` block appended to the system prompt.
- The block lists URLs **from the agent's point of view**:
  - The Agent Server is always reachable as `http://localhost:<port>` from inside the sandbox — but that is _you_, not the automation backend.
  - Host-side services (ingress, Vite, automation) are reachable as `http://localhost:<port>`.
- Agents should treat the `<RUNTIME_SERVICES>` block as authoritative: don't hardcode `localhost:8000` for "the automation server", and don't probe random ports trying to discover services. If the block says automation is not running, skip `/api/automation` calls; otherwise use the listed `url_from_agent` + `api_prefix` (default `/api/automation`) and the `X-Session-API-Key: $OPENHANDS_AUTOMATION_API_KEY` header.
- The launcher → backend → frontend → suffix plumbing is:
  - `scripts/runtime-services-info.mjs::buildRuntimeServicesInfo()` — dependency-free module that constructs the info object; also runs as a CLI for the Docker entrypoint. Re-exported by `scripts/dev-safe.mjs` for backward compat.
  - `scripts/dev-with-automation.mjs::buildAutomationRuntimeServicesInfo()` — wraps it with automation details. `dev-with-automation`, `dev-static`, and the published binary pass the JSON to `scripts/ingress.mjs` or `scripts/static-server.mjs` via `--runtime-services-info`.
  - `scripts/ingress.mjs` and `scripts/static-server.mjs` proxy the real agent-server `/server_info` response and append `runtime_services` when configured. This keeps version/tool compatibility fields authoritative from the SDK while letting the Agent Canvas stack advertise automation/frontend/ingress topology.
  - `src/api/agent-server-adapter.ts::fetchBackendRuntimeServicesInfo()` reads `runtime_services` from cached or freshly fetched `/server_info`; `buildRuntimeServicesSystemSuffix()` renders the `<RUNTIME_SERVICES>` markdown block; `buildAgentContext()` attaches it to `agent_context.system_message_suffix` when present.
  - E2E coverage: the mock-LLM automation test (`tests/e2e/mock-llm/automations/mock-llm-automation.spec.ts`) verifies the `<RUNTIME_SERVICES>` block reaches the LLM via `getMockLLMRequests()` and checks for Agent Server, Automation backend, and `/api/automation` entries.

### `/server_info.runtime_services` shape

The `runtime_services` value is a JSON object of:

```json
{
  "mode": "dev:automation",
  "services": {
    "agent_server": {
      "description": "The OpenHands Agent Server this agent is running inside. ...",
      "url_from_agent": "http://localhost:18000"
    },
    "ingress": {
      "description": "Unified entry point. Routes /api/automation/* ...",
      "url_from_agent": "http://localhost:8000"
    },
    "frontend": {
      "kind": "vite",
      "description": "Vite dev server hosting the agent-canvas frontend.",
      "url_from_agent": "http://localhost:3001"
    },
    "automation": {
      "description": "OpenHands Automations service. All routes are mounted under '/api/automation'. Authenticate with header 'X-Session-API-Key: $OPENHANDS_AUTOMATION_API_KEY'.",
      "url_from_agent": "http://localhost:18001",
      "api_prefix": "/api/automation",
      "docs_url": "http://localhost:18001/api/automation/docs",
      "openapi_url": "http://localhost:18001/api/automation/openapi.json",
      "auth_env_var": "OPENHANDS_AUTOMATION_API_KEY"
    }
  }
}
```

All keys under `services` are optional and omitted when the corresponding service isn't running. `frontend.kind` is `"vite"` for dev launchers running the Vite dev server and `"static"` for stacks serving a pre-built `build/` directory (`dev:static`, the published `agent-canvas` binary).

### Example `<RUNTIME_SERVICES>` block (dev with automation)

```
<RUNTIME_SERVICES>
You are running inside an agent-canvas dev stack started in 'dev:automation' mode.
The following services are reachable from your sandbox. URLs are written
from your point of view (i.e., as you should curl/fetch them).

* Agent Server (you): http://localhost:18000
    The OpenHands Agent Server this agent is running inside. Tool calls (terminal, file_editor, browser, etc.) execute here.
* Ingress: http://localhost:8000
    Unified entry point. Routes /api/automation/* to the automation backend, /api/* and /sockets to the agent-server, and /* to the frontend.
* Frontend: http://localhost:3001
    Vite dev server hosting the agent-canvas frontend.
* Automation backend: http://localhost:18001
    OpenHands Automations service. All routes are mounted under '/api/automation'. Authenticate with header 'X-Session-API-Key: $OPENHANDS_AUTOMATION_API_KEY'.
    Docs:    http://localhost:18001/api/automation/docs
    OpenAPI: http://localhost:18001/api/automation/openapi.json
    Auth:    header 'X-Session-API-Key: $OPENHANDS_AUTOMATION_API_KEY'

Trust this block over guessing: do not assume any other URLs are running.
In particular, http://localhost:18000 inside your sandbox is the Agent Server
you are running inside of — NOT the automation backend.
</RUNTIME_SERVICES>
```

- README expectation: keep the first section as a concrete, chronological from-scratch quickstart for running this frontend against a real `openhands-agent-server` (clone, install prerequisites, optional `.env`, run `npm run dev`).
- Windows-specific command syntax (PowerShell) lives in `README.windows.md`. When changing install / Docker sandbox instructions in `README.md`, update `README.windows.md` in the same PR to keep them in sync.
- `scripts/dev-safe.mjs` uses `uvx` for temporary agent-server installation — no permanent `uv tool install` needed. Environment variables (highest precedence first):
  - `OH_AGENT_SERVER_LOCAL_PATH` — absolute path to a local `software-agent-sdk` checkout. Runs the local checkout via `uvx` with `--with-editable` for `openhands-sdk`/`openhands-tools`/`openhands-workspace` and `--reinstall` for `openhands-agent-server`, so SDK edits are picked up on restart. Highest precedence.
  - `OH_AGENT_SERVER_USE_LOCAL_VENV=1` — explicit opt-in with
    `OH_AGENT_SERVER_LOCAL_PATH` to launch that checkout's `.venv` Python directly
    (`.venv/Scripts/python.exe` on Windows, `.venv/bin/python` elsewhere). Prepare
    it with the committed `uv.lock` using `uv sync --frozen` in the SDK checkout.
    This avoids a new uvx resolution/download for the Agent Server only; automation
    retains its normal pinned uvx launch. Missing environments fail with setup
    guidance. Never enable this for released/git sources or silently substitute a
    global Python. Preserve the ordinary state directories and encryption keys.
  - `OH_AGENT_SERVER_GIT_REF` — git commit SHA or branch name (takes precedence over version)
  - `OH_AGENT_SERVER_VERSION` — specific PyPI version (e.g., "1.66.0")
  - `UV_PYTHON` — Python version or range uvx may use for agent-server and automation. Defaults to `python.uvxRequest` in `config/defaults.json` (`>=3.12,<3.15`), so a machine with no supported Python downloads the newest 3.14 instead of the newest CPython, whose wheels the SDK's compiled dependencies lag behind (#18654).
  - `UV_CONSTRAINT` — your own uv constraints file. By default the launchers pass `config/python-constraints.txt` to uvx as `--constraints` for the released agent-server and automation, so every launch installs the same dependency versions instead of whatever PyPI published last (#20321). The file is used only for the default release: another version, a git ref or a local checkout resolves unpinned, as does a uv older than 0.6.5. `scripts/gen-python-constraints.mjs` writes the file from the launch commands, with third-party versions at least seven days old; `bump-pins.yml` runs it on every pin bump and once a week. After editing a pin in `config/defaults.json` by hand, run it too, or `gen-python-constraints.test.ts` fails.
  - `OH_SECRET_KEY` — secret key for settings encryption; auto-generated and persisted to `~/.openhands/agent-canvas/secret-key.txt` on first run (same file Docker uses), ensuring dev mode and Docker share the same key when both mount the same `~/.openhands` directory. Override with the env var to pin a specific key.
  - `SESSION_API_KEY` / `OH_SESSION_API_KEYS_0` / `VITE_SESSION_API_KEY` — session API key for agent-server authentication; auto-generated using `crypto.randomBytes(32)` if not set, passed to both agent-server (`OH_SESSION_API_KEYS_0`) and frontend (`VITE_SESSION_API_KEY`)
  - Default: released PyPI version `1.66.0` for agent-server SDK libraries

- Security: launchers generate and persist a 64-character session API key at `~/.openhands/agent-canvas/session-api-key.txt` unless overridden. The agent-server and automation backend share that session key. `OH_SECRET_KEY` protects settings encryption and is persisted separately at `~/.openhands/agent-canvas/secret-key.txt`. `AUTOMATION_KV_SECRET` encrypts automation KV state and must not follow the session key: unless set explicitly, `dev-with-automation.mjs` and `docker/entrypoint.sh` pin it on first launch in `<state dir>/automation-kv-secret.txt` (`~/.openhands/agent-canvas/` by default), seeded with the session key earlier versions passed, and reuse it afterwards. Rotating the session key leaves it unchanged; deleting the file makes existing KV state unreadable.
- `scripts/dev-safe.mjs` should fail fast if `uvx` cannot be spawned (for example missing PATH entries).
- `tools/` holds Python modules the agent-server can import: `buildAgentServerEnv` exposes the directory through `OH_EXTRA_PYTHON_PATH` (Docker: `/opt/agent-canvas/tools`, see `docker/entrypoint.sh`). `tools/canvas_ui_tool.py` is imported at startup via `--import-modules canvas_ui_tool` (appended by `buildAgentServerCommand` and by both launch lines in `docker/entrypoint.sh`), not only lazily from persisted conversation metadata: besides the legacy `canvas_ui` registration it registers the SDK's builtin `FinishTool`, so `openhands-automation` ≥ 1.9.0 presets — which dispatch remote conversations with `finish_tool_response_schema=TaskOutcome` and advertise the tool as the non-self-registering `openhands.sdk.tool.builtins.finish` — do not fail every run with `ToolDefinition 'FinishTool' is not registered`. Remove that registration once the SDK registers builtins for remote conversations.
- Every launcher points the agent-server at the installed `@openhands/extensions` package through `EXTENSIONS_PATH`, so the public skills Agent Profiles select (`public_skills`) are the files Canvas bundles and nothing is cloned. `buildAgentServerEnv` sets it from `resolveExtensionsDir()` unless the environment already sets one; Docker copies the package to `/opt/agent-canvas/node_modules/@openhands/extensions` and exports it in `docker/entrypoint.sh`; the desktop app ships it through `RUNTIME_PACKAGES` in `electron-builder.config.mjs`.
- `npm run dev` runs the full local stack via `uvx` (agent-server + automation backend + Vite dev server + ingress proxy) with no Docker dependency. `npm run dev:static` does the same but serves a production build of the frontend instead of the Vite dev server.
- `scripts/dev-with-automation.mjs` runs the full stack: agent-server, automation backend (both via uvx), frontend server, and ingress proxy. It defaults to Vite when run directly, supports `--static` for an existing build, and supports `--dynamic` so wrappers that default static can opt back into Vite. Uses a standalone ingress proxy (`scripts/ingress.mjs`) to route traffic:
  - Keep `SIGINT`, `SIGTERM`, and `SIGHUP` wired through the coordinated shutdown handler. Services run in detached process groups on POSIX, so cleanup must use `signalProcessTree()` rather than signaling only the direct child; regression coverage lives in `__tests__/scripts/dev-with-automation.test.ts`.
  - `main()` prints the banner without waiting for the automation backend, then watches `/api/automation/health` in the background. If automation exits before it is healthy (a failed database migration, #18299), the launcher stops every service it started and calls `onStackFailure`: the CLI exits 1, and Electron replaces the splash or main window with its startup-failure screen. A slow start only logs a timeout. The Docker entrypoint still tolerates a dead automation backend.
  - The ingress and the static frontend run under `superviseService()`: when either exits on its own (the ingress crashed natively on Windows while the rest of the stack kept running, #19255), it is started again after a second, up to three times. A fourth exit stops every service and calls `onStackFailure`, so the launcher never keeps running with nothing on the UI port. Services passed through it must forward `onUnexpectedExit` to `spawnService`.
  - `/api/automation/*` → automation backend (:18001)
  - `/api/*`, `/sockets`, etc. → agent server (:18000)
  - `/*` (default) → frontend server (:3001), either Vite or static depending on launcher mode
  - Environment variables: `PORT` (ingress port, default from `config/defaults.json`), `OH_AUTOMATION_GIT_REF` (git ref, overrides default version), and `OH_AUTOMATION_VERSION` (defaults to `versions.automation` in `config/defaults.json`)
  - `scripts/check-sdk-version-sync.mjs` checks the released `openhands-automation` package against `versions.agentServer` in `config/defaults.json`; these must always match — if the automation package's SDK dependencies differ from `agentServer`, the check fails.
  - Access points: `http://localhost:8000/` (main UI), `http://localhost:8000/api/automation/docs` (API docs)
  - Security: the automation backend receives the same session key as the agent-server through `AUTOMATION_LOCAL_API_KEY`; the frontend does not bake a separate automation API key.
- `scripts/ingress.mjs` is a standalone HTTP reverse proxy that can be used independently to route traffic to multiple backends based on URL path prefix.
- `scripts/dev-safe.mjs` (now `npm run dev:minimal`) runs just agent-server + Vite without automation.
- **Backend log level**: every Canvas launch path defaults the spawned backends to `WARNING` so a plain launch is readable — at `INFO` the automation service's `setup_all_loggers()` raises _every_ registered logger, including `sqlalchemy.orm`, which emits hundreds of model-mapping lines before the service is reachable. The policy lives in `scripts/dev-safe.mjs` (`DEFAULT_BACKEND_LOG_LEVEL`, `backendLogLevel()`, `buildBackendLogEnv()`), which `dev-with-automation.mjs`, `dev-static.mjs`, and `docker/entrypoint.sh` all use; the same resolved level is passed to Uvicorn's `--log-level`, because that flag — not `LOG_LEVEL` — governs the startup banner and per-request access lines. Precedence: `--verbose` > an explicit `LOG_LEVEL` / `AUTOMATION_LOG_LEVEL` > the `WARNING` default. Standalone automation-service deployments keep their own `INFO` default; only what Canvas passes changes. `WARNING` rather than `ERROR` is deliberate — `ERROR` would also hide the workspace-retention warning.
  - The two sides accept different vocabularies, so the Uvicorn argument is narrowed by `uvicornLogLevel()` (and the shell's `uvicorn_log_level()` in the entrypoint) rather than forwarded verbatim. The app reads `LOG_LEVEL` through Python's logging module, which also understands `WARN`, `FATAL`, `NOTSET` and numeric levels; Uvicorn validates `--log-level` with a `click.Choice` over `critical | error | warning | info | debug | trace` and exits `2` on anything else, which would take the service — and the dev stack — down. Aliases map to their equivalents (`WARN` → `warning`, `FATAL` → `critical`), numbers map to the nearest name, and values with no Uvicorn equivalent (`NOTSET`, `0`, unrecognized strings) fall back to `info`, Uvicorn's own default. The env value keeps its raw form; only the CLI argument is narrowed.

- **Centralized config**: `config/defaults.json` is the single source of truth for version pins (agent-server, automation, automation SDK), port defaults, persistence paths, and package names. All consumers read from this file:
  - JS scripts (`dev-safe.mjs`, `dev-with-automation.mjs`, `check-sdk-version-sync.mjs`) read it via `JSON.parse(readFileSync(...))`.
  - Docker: a `config-gen` build stage converts the JSON to `/opt/agent-canvas/defaults.env` (shell-sourceable); `entrypoint.sh` sources it at startup.
  - CI workflow: a `Read defaults from config/defaults.json` step uses `node -p` to extract values into `$GITHUB_OUTPUT`.
  - Dockerfile ARG defaults are kept as fallbacks for local `docker build` without the CI workflow; CI always passes `--build-arg` overrides from the JSON.
  - To bump a version, edit `config/defaults.json` only — the JS scripts, Docker build, and CI workflow all derive their values from it.
- Docker all-in-one image: `.github/workflows/docker.yml` builds and publishes `ghcr.io/openhands/agent-canvas` — a combined image that bundles the agent-server (from `ghcr.io/openhands/agent-server`), the automation server (`openhands-automation` via pip), and the agent-canvas frontend (static build). The Dockerfile lives at `docker/Dockerfile`, the entrypoint at `docker/entrypoint.sh`. The workflow structure mirrors the SDK repo's `server.yml`: a `build-and-push-image` matrix job (2 × arch: amd64 on `ubuntu-24.04`, arm64 on `ubuntu-24.04-arm`) pushes arch-suffixed tags, then `merge-manifests` creates multi-arch manifests via `docker buildx imagetools create`, then `consolidate-build-info` aggregates artifacts, and `update-pr-description` updates the PR body (using `<!-- AGENT_CANVAS_DOCKER_START -->` / `<!-- AGENT_CANVAS_DOCKER_END -->` markers). The workflow triggers on push to main, `v*` tags (releases), PRs, and `workflow_dispatch`. On release tags it also pushes semver tags (e.g. `1.2.3`, `1.2`, `1`, `latest`). Fork PRs are skipped (no GHCR auth). On PRs that link an `OpenHands/software-agent-sdk` PR in the description, the Docker workflow uses that SDK PR's published branch image (`ghcr.io/openhands/agent-server:<branch-with-slashes-as-dashes>-python`) as the agent-server base image unless a `workflow_dispatch` input explicitly overrides it. The image exposes port 8000 as a unified entry point: `/api/automation/*` → automation (:18001), `/api/*` → agent-server (:18000), `/*` → static frontend. The Dockerfile accepts the public `VITE_POSTHOG_API_KEY` build arg; CI passes staging for PR/main images and production for tagged releases. The npm release workflow passes the same production key to both the app and library builds. The entrypoint auto-generates **both** the session API key and `OH_SECRET_KEY` (persisted to `~/.openhands/agent-canvas/session-api-key.txt` and `secret-key.txt` respectively) when none is provided, so the image runs secure by default. Users can override either via env var (`OH_SECRET_KEY`, `SESSION_API_KEY` / `OH_SESSION_API_KEYS_0`). `scripts/dev-safe.mjs` uses the same `secret-key.txt` file, so dev mode and Docker share the same key when both use the same `~/.openhands` directory.
