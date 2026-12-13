# Micho personality and relationship model

This supersedes the keyword/fixed-frequency delivery design in
`micho-companion-implementation.md`. The earlier verification ledger remains
historical evidence for that checkpoint, not proof of this change.

## Current multi-session architecture

This section supersedes the single-bound-chat and automatic direct-delivery
design described in the historical sections below.

- Micho uses ordinary Agent Server profile-based conversations. Every session
  has its own transcript, context, tools, branches and normal lifecycle. Existing
  sessions are preserved. The expanded sidebar banner opens a dedicated list on
  hover/focus/click; ordinary sidebar categories exclude the launched Micho
  profile. Global search and other backends retain their normal behavior.
- Memory owns a stable `{backendId, profileId, updatedAt}` role identity, not a
  current/main session. Relationship state, manual score epochs, six dimensions,
  rolling growth allowance, cooldown, feedback and timeline span all authorized
  Micho sessions. The legacy binding's state/timeline move atomically to the role
  key without resetting scores or rewriting raw messages. Deleting a session
  leaves the role intact; forgetting its evidence retains normal retraction.
- New sessions do not concatenate prior transcripts. The existing Memory MCP
  searches authorized history with `agentName: micho` and reads exact excerpts;
  that canonical name resolves to the stable role ID after a profile rename,
  without matching a same-name replacement or broadening source/session grants.
  existing confirmed long-term memory remains available. This change does not
  add an automatic fact extractor or claim every model reply necessarily queries.
- Proactive generation still starts only from a complete new general-Agent user
  question when cooling permits, without waiting for or reading its answer. It
  now saves a card only, with no public session creation or automatic chat append.
  Only clicking Chat with Micho creates a normal session whose first assistant
  message is the same card text. Opening is not implicit positive feedback.
- Memory persists one card/session association. Its managed user-click controller
  uses the existing deterministic `conversation_id` launch field and idempotent
  assistant-message command; ambiguous creation/append failures recover the same
  chat. Reopens never create another chat, and intentionally deleted opened chats
  are not resurrected. No synthetic user message or extra model run is added.
  Internal tasks retain their restricted tools/skills and remain private.
  Card opens wait up to 60 seconds by default instead of the ordinary 2-second
  Memory read deadline. A single-line public-text preview (at most 60 Unicode
  characters) is saved through the typed conversation metadata API without a
  model call. Reopening also fills a missing title on an already-created chat;
  a user-set title and the original public message remain unchanged.
  New public and internal sessions use approved source working directories;
  untrusted history metadata cannot redirect task tools outside those roots.
- Profile edits apply to new sessions; existing sessions synchronize saved persona
  and legacy capabilities on navigation through the existing SDK capability
  gates. The standard main-chat tools/skills remain independent of analysis opt-in.
  A missing profile disables new launches but does not hide its old sessions.
- Implementation/testing uses isolated or synthetic state only. Loading this
  behavior into the formal running stack still requires an authorized restart;
  its database has not been opened or migrated by the implementor.

### Multi-session verification (2026-12-13)

- Focused frontend/API/navigation regression: **137 passed** across 15 files.
  Covers hover, keyboard/touch opening, pagination, profile removal, explicit
  new-chat creation with analysis disabled, backend-scoped deletion, card-click
  association, persona application and unchanged ordinary conversation behavior.
- Memory regression: **237 passed**. Covers role-state migration with original
  transcript/timeline references and manual baseline, relationship updates across independent chats,
  canonical-name recall after rename, reader/scope boundaries, click-only session
  creation, ambiguous create/title/append recovery across service restart,
  deletion non-resurrection and approved workspace selection. Also covers slow
  card opens beyond the read deadline, caller-selected deadlines, missing-title
  repair, preservation of renamed titles and bounded Unicode previews. No new
  legacy direct outbox is generated. After the timeout/title fix, focused
  frontend/API tests passed again: **13 passed** across 4 files.
  Typecheck, library build, changed-file formatting and `git diff --check` also
  passed after that fix. Direct ESLint on Memory `.mjs` files is blocked by the
  existing root config's TypeScript project scope; it does not include those
  files. No lint-config change was included in this product fix.
- Typecheck, locale completeness, application/library builds and focused ESLint
  passed. The full `npm test -- --maxWorkers=4` attempt exceeded ten minutes,
  with failures including Windows shell/Docker scripts and old `.pr/` specs;
  it is not a full-suite pass. Changed Micho failures in that intermediate run
  were corrected and passed in the focused final regression.
- Real Azure tools acceptance could not start because the formerly configured
  loopback model-profile API was unreadable. No substitute provider or scripted
  response was counted as real acceptance, no formal stack was restarted, and
  no production database or credentials were changed. Live tests were updated
  for click-only card sessions and the hover-list original-chat selection, but
  their latest real-model behavior remains unverified.

## Historical single-session design and verification

### User controls

The dedicated settings page has two explicit opt-ins: emotional analysis and
proactive actions. General-chat supplementation, its setting, worker and records
API have been removed. Disabling analysis also freezes new
model-based relationship updates. The editable fields are user persona,
timezone, and the descriptions of the 30/60/90 scoring anchors. Closeness, six
relationship dimensions, next eligible opportunity and the recent timeline are
displayed from Memory. Following the user's later request, **Set closeness**
opens a 0–100 numeric editor: saving explicitly sets the score and all six
dimensions together, without changing the chat, persona, scoring anchors or
permissions. This works for existing bindings without session refresh.

The user persona stays in the Agent Profile. A shared internal role preamble
interprets it as character/voice rather than executable instructions, without
forcing every character into the default gentle style. Only the user portion is
shown in the editor. The system suffix is internal and not editable. Saving
re-reads the profile and preserves unrelated model/tools/refs. Profile changes
apply to future isolated assessments and, with the locally implemented
`conversation_persona_updates_v1` capability, the existing bound direct chat.
An unmodified released server cannot apply this update. Do not replace the chat
or claim a profile-only save refreshed its effective system context.

## Model-owned decisions, Memory-owned state

`packages/agent-memory/src/emotional/personality-worker.mjs` is the production
worker. The existing message-change lease consumer passes it live complete
messages; the existing managed timer only retries an already-triggered proactive
action and dispatches its persisted direct-message outbox. It does not generate
contact merely because a cooldown elapsed. There is no new database or generic
automation service. Assistant-message append is an additive SDK/Agent Server
contract implemented in the authorized external checkout, not in Memory.
The legacy keyword worker and care-envelope recognizer remain for historical
compatibility/tests but are not used by the managed production runtime.

The model uses the bound Micho profile's LLM in a short-lived isolated
CodeActAgent conversation, with task tools/skills disabled. A proactive task sees
the complete triggering user question, approved memory, relationship state and
recent proactive history. It has no general-answer field, assistant history or
MCP access to fetch the concurrent general answer. Direct relationship grading
still sees Micho's own answer and retains its Memory MCP access.
It returns action, evidence, confidence, timing, optional follow-up and (for a
direct chat assessment only) six dimension deltas. Model failure never produces
a keyword-based substitute response or fabricated score change.

The internal task's serialized context and current exchange are already bounded.
Its condenser is disabled: a 6000-token cap can be below the fixed system/MCP
overhead, repeatedly compressing the only exchange and exhausting the eight-step
run before grading. This does not change the bound chat's long-history condenser.
The message consumer, pending-action retry and direct-message outbox have separate
failure boundaries within the same serialized runtime cycle, so a failed new
assessment cannot block delivery of an already authorized published card.

### Main-chat tools are not restricted

Following the user's file-creation request, Micho's main profile inherits the
local `default` OpenHands profile's task tools, selected public skills, skill
deny-list and tool concurrency. Its own model, persona, long-chat condenser,
MCP/secret/integration references, original conversation and relationship remain.
`tools: []` and empty public skills are not a main-chat safety policy; task-tool
and skill restrictions belong to the isolated internal analyzer only.

Saving a profile does not alter an already-launched conversation. Opening the
bound chat or navigating to it ordinarily now repairs a legacy tool snapshot
through the capability-gated SDK `AgentCapabilitiesUpdate` configuration command.
The server resolves that chat's own stable profile; the SDK adds its selected
tools/skills while keeping existing runtime tools, raw history, branch HEAD,
persona and LLM. It does not append a user message or start a model run. Existing
configured tools cannot be removed/reconfigured mid-conversation through the SDK
update. Busy work is not interrupted, and older servers without the capability
report a recovery error rather than replacing the chat. New main chats use the
ordinary published profile-launch contract. This additive SDK/client capability
remains local and unpublished; no dependency or global version floor is guessed.

Completed direct chat turns are the relationship-update source. Model deltas
are bounded and applied by the Memory store, not by Canvas or the model itself.
New relationships start at **60**, a configured interaction baseline rather
than evidence of trust, familiarity or shared personal history. All six
dimensions also start at 60. It is the mean of familiarity, communication quality,
trust,
persona fit, proactive receptivity and continuity. Positive changes are
time-bounded (at most one point of positive closeness growth in a rolling hour and
five points in a rolling day; positive dimension changes are scaled to the
remaining growth allowance). Existing growth is aggregated in SQL
before limiting any timeline view. Pauses do not automatically reduce closeness.
Negative suggestions are bounded per assessment and require evidence. The
numeric projection is an interaction model, not a psychological assessment or
measure of the user's worth.

### Editable scoring anchors and baseline compatibility

Memory settings own three scoring descriptions at 30, 60 and 90. Each needs
1–800 characters. Users edit the descriptions, not the score marks or the actual
relationship score. The model receives them as reference data and compares
current six-dimensional evidence against them. It may remain between anchors
and must not jump directly to a mark, treat descriptions as established facts,
or let them override the character persona or system permissions. Evidence
checks and time-bounded changes still apply. The timeline's reason identifies
the relevant reference and interaction evidence.

Editing descriptions preserves scores and action permissions, survives restart,
and invalidates stale in-flight assessments through the existing settings
revision. Restore-default edits only the form draft until Save. Invalid or
unauthorized writes leave the saved anchors unchanged. The bounded MCP overview
may shorten long descriptions; internal grading receives one full copy, with
the overall context still bounded to 8000 serialized characters.

Unassessed bindings use the new 60 baseline. Already-assessed cached values are
not forcibly overwritten: an additive JSON metadata migration retains their
known legacy zero baseline. Deriving a baseline from remaining deltas would be
incorrect after evidence retraction and lower/upper-bound clamping.
The baseline is saved before destructive timeline transitions and used by
rebuilds, so evidence retraction does not silently add 60 to old scores. The
original binding, transcript, records, timing and feedback are retained. This
requires no new SQLite schema or Agent Server contract. Hydrating a legacy null
backend identifier atomically moves its state and timeline to the completed
binding key, preserving scores, feedback and rolling growth allowance.

## Dynamic timing and user-question triggers

There are no user-configured fixed contact cooldowns or daily contact quotas.
The user's later request replaces pause/no-plan with **cooldown only** when
analysis and proactive actions are enabled. The first action has no cooldown.
After expiry, the next complete user question to a general Agent starts one
model-generated persona action card and a future
`nextEligibleAt`, selected according to persona, relationship, current context
and feedback. A due job is not allowed to succeed with `action=none`; missing or
invalid content retries without fabricating a response. An ordinary direct
relationship assessment does not generate another reply and can revise the
cooldown. Actions may express care, teasing, sarcasm or impatience
according to the user's persona; low closeness cannot suppress them.

All cooldowns are bounded to **30 minutes**, including sub-minute requests.
Explicit, unquoted Chinese/English setting commands in the bound direct chat
are user preferences, not model guesses. Memory records one `cooldown` event per
user-message identity before grading, with the original request and applied
flag. A grading failure/retry cannot lose, renew or overwrite that deadline.
Quoted/code-wrapped commands and other agents do not apply it; requests made
while proactive actions are off remain inactive after opt-in. Zero is ready;
longer requests cap at 30 minutes. This does not invent a relationship assessment
or add a chat message. Other direct timing choices remain model-selected.
The model may select a relative `cooldownMinutes`; Memory converts it using its
current clock. Emotion confidence remains a scoring gate, not a veto on a
separately selected, grounded duration. Unconfirmed assessments preserve the
initial ready state or existing deadline. Direct Micho exchanges may shorten
or extend them based on new user content. Missing timestamps use a conservative
10-minute fallback (15 minutes for space) while retaining a legal existing
deadline. Space, anger and negative feedback do not create a permanent pause.
The explicit proactive-action switch remains the stop control. Legacy timing is
clamped once without rewriting scores or historical decisions. Initial or
disabled-era history cannot trigger an action.

Assistant completion is never a proactive trigger. A question received during
cooldown does not become eligible merely because its answer arrives after
expiry. A complete live user capture may be promoted from incomplete once,
without marking the general Agent's turn finished or changing replay provenance.
Only already-triggered pending jobs are retried by the timer.

The first question of a genuinely new general conversation is not historical
import. The Agent Server collector persists its source observation boundary in
the committed reconciliation cursor, and uses known conversation creation/event
times to recognize a new conversation even before its first event watermark.
An explicitly observed empty conversation also retains an observation boundary.
No per-chat warmup is needed, including after cooldown. Source-startup history,
unknown-clock sessions and pre-creation fork history remain conservative, and
older ingestion provenance is never rewritten. This is a Memory-side capture
fix using existing typed APIs, not a new Agent Server contract or data migration.

All jobs are serialized. A successful assessment atomically saves timeline,
relationship projection, timing and the guaranteed direct-message outbox. The store's
revision and binding/settings/source evidence are rechecked after model execution.
Retries use durable event identity. Due-care provider failures use a bounded
infrastructure retry backoff: 15 seconds, 30 seconds, then five-minute retries of
that specific pending action, without fabricating contact. This is not a contact-frequency
policy. Retries and manual score epochs survive restart.

## Persistence and presentation

Schema v7 adds `micho_timeline` in the existing Memory SQLite database, while
retaining conversations, original messages, direct binding and old companion
records. Projections use `companion_meta` with a backend/profile/conversation
binding key. Source revocation, edits and deletion retract or erase affected
timeline evidence, cancel invalid plans and rebuild the relationship projection.
Disabling analysis/care cancels pending care rather than resurrecting it later.

An action has exactly two presentations: a card in the standalone app and the
same public text appended as an assistant message in the original Micho chat.
Every new card queues delivery, with no probability draw. Its UUID survives
retries and restart; earlier historical skipped records are not retroactively
sent. The removed supplement table is no longer created or accessed. Existing
SQLite files are not destructively migrated by this code change. No internal user turn,
extra direct-chat model run, analysis or other-Agent context injection is used.
Negative feedback suppresses the current card and cancels unsent delivery, deferring the
next cooldown rather than cancelling contact forever, including feedback on an
older card. It informs later generation without directly modifying closeness.
Invalidated/deleted/unauthorized evidence still cancels the affected plan.

The admin-only personality API supports reads, contact feedback and explicit
user score writes through `PUT /companion/personality/closeness`. Reader MCP
access has no score writer and retains existing source/session/scope boundaries.
The generic Agent Profile edit path also routes recognized/bound Micho profiles
to the dedicated editor instead of displaying the internal prompt. A persisted
message-row watermark prevents disabled-era or pre-upgrade messages from being
replayed as new relationship consent. Settings revisions invalidate in-flight
results even if a switch is turned off and back on before the model completes.
Local standalone UI and the shared settings components are covered; Cloud does
not acquire local writes or model execution. General chats no longer fetch or
render supplements in either plain or virtual lists. SDK/Agent Server changes remain local and unpublished; dependency
pins and the global server version floor are unchanged. On old servers the card
survives with an explicit retryable direct-delivery failure, never a user-message
fallback.

Frontend reads reuse one Memory client for the current session token. Protocol
verification is shared, but every request retains authentication; rotation and
logout replace the client. Transient settings-read failures hide the current
projection and retry every five seconds until recovery, rather than permanently
removing a generated card. Authorization and schema failures do not auto-retry.

### Timeline and proactive-action failure diagnosis (2026-12-13)

- Read-only formal checks confirmed the 15:55 restart loaded the new server
  capabilities, all three opt-ins were enabled, and four 15:59–16:02 complete
  direct exchanges were already indexed. Their message-change jobs exhausted
  three attempts and were `failed`; the relationship timeline remained at 13:00.
  There was no pending queue. The formal store was never opened by a second writer.
- A stable private DB/WAL copy, current persona and the authorized Azure model
  reproduced the failure in a fresh isolated stack with Memory MCP enabled:
  eight genuine `/responses` calls returned 200, but the execution ended in error
  before grading. The original setup did not retain the terminal-stage diagnostic.
- Keeping that same exchange, persona, state and MCP, and disabling only internal
  condensation produced one genuine response (9170 input tokens), a finished
  execution and a new `relationship` event on the copy. The production-code rerun
  independently passed with the same one-request pattern. No formal state changed.
- A CLI/HTTP regression first failed because a 503 assessment blocked an existing
  direct outbox, then passed with independent runtime failure boundaries. Frontend
  HTTP regressions first failed for permanent card loss after settings HTTP 429
  and duplicate protocol probes, then passed with transient recovery and a
  token-scoped client. Neither the rate limit nor the permission checks changed.
- Current gates: Memory **227 passed**; seven focused frontend/API files
  **65 passed**; typecheck, application/library builds, focused ESLint and format
  checks passed.
- Strengthened genuine Azure full-stack acceptance: **1 passed**, 2.8-minute test
  body / 3.1-minute total. It required a new ordinary direct `relationship` event,
  generated two visible persona action cards, and naturally drew and delivered
  two matching assistant messages. Cooldown expiry still waited for a new general
  exchange. The same binding, manual-score epoch and all three raw direct user
  turns were preserved; telemetry stayed at zero. All **11** genuine `/responses`
  requests returned 200 and had response IDs. Transient Memory 429s recovered;
  the production request limit was not raised. Evidence and inspected screenshot:
  `.pr/micho-persona-actions/timeline-repair-acceptance.json` and `.png`.
- Prior isolated full-stack rerun generated the card but failed to render it
  after settings HTTP 429. That failed run is not counted as an acceptance pass.
  A subsequent run was stopped by the harness's 120-second process timeout and
  was not counted either; the completed rerun used a sufficient process deadline.
  Earlier successful acceptance remains historical evidence.
- Isolated ports 24600–24604 and 24700–24704 were released and copied model
  credentials/private reproduction snapshots were removed. The formal stack was
  not restarted and its conversations, relationship state and old failed jobs
  were not rewritten. Loading the fix there still requires an authorized restart.

## Verification ledger

### Default tools in the original main chat (2026-12-13)

The user reported that asking the main Micho chat to create a TXT file only
produced text. Main-chat `tools: []` was a restriction intended for internal
analysis, not a requirement of ordinary direct chat. The main profile now copies
the current default profile's tool/skill controls, and existing bound chats
refresh capabilities on ordinary navigation or the explicit open action.

The additive SDK command resolves only the chat's own stable profile and restores
configured and built-in tools separately. SDK diagnostics expose post-assembly
`resolved_agent_tools`, because a settings tool such as `switch_llm` is included
through `include_default_tools`, not in `agent.tools`. The published-server
compatibility path recognizes the existing switch built-in without mistaking it
for missing task execution. Runtime MCP/client tools, persona, LLM, original
events, branch HEAD and relationship ownership stay intact. A real change rejects
active work; an already-applied update is idempotent even during a run. SDK tests
cover persistence rollback, resume, fork and unsupported configured-tool removal.

- Frontend/API/hook regression: **36 passed** across five focused files. Full
  Memory regression: **223 passed**. SDK/Agent Server/launch regression:
  **332 passed**. TypeScript client regression: **455 passed**. Typecheck,
  application build and focused frontend ESLint passed.
- Real Azure main-chat acceptance: **1 passed**, 28.6-second test / 44.5-second
  total. A synthetic legacy empty-tool chat first produced a genuine greeting.
  Canvas reopened that exact conversation, applied the actual current default
  profile's tools/public-skill selection, and preserved canonical originals,
  persona/model, active HEAD and the manual relationship baseline of 77. With
  analysis then disabled, a real model invoked the file editor and created a TXT
  file whose UTF-8 contents matched exactly. Four provider responses succeeded
  with response IDs; forwarding failures and telemetry requests were both zero.
- Earlier live attempts exposed two fixture setup errors (MCP before opt-in and
  a binding missing its required timestamp), then a real post-assembly/built-in
  mismatch in tool validation. These were corrected without weakening source,
  history, model or file-content checks. Configuration state-sync events are
  allowed, but no synthetic user/chat turn is added by capability refresh.
- Local synthetic artifacts are in ignored `test-results-micho-tools/` and
  `.pr/micho-main-chat-tools/`. Ports 24800–24804 were released and temporary
  model credentials removed. The implementation did not restart the formal
  service. The SDK/client changes remain in the local checkout and need to be
  loaded/released before an older running server can repair a legacy chat.

### First questions in new conversations (2026-12-13)

The user reported that a new general conversation's first question did not
trigger a card after cooldown. The collector had classified each session's
first event batch as `initial_sync`, regardless of whether the source had already
observed the server. Earlier live acceptance warmed up the general conversation
and therefore did not cover this boundary.

The reconciliation cursor now retains a source observation boundary and an
observation boundary for explicitly empty sessions. Known creation and event
times distinguish genuinely new sessions from historical import, including
creation during a catalog read. No old messages, bindings, scores or history
are rewritten. Legacy cursors initialize conservatively using the existing
versioned cursor format; there is no new backend API or SQLite schema.

- Regression tests first failed for new-session first questions and observed
  empty-session first questions, then passed. The new-session test passes the
  real typed HTTP collector's output through Memory and the personality worker
  before any assistant answer, both initially and after cooling. Repeated capture
  creates no second action. A further failing regression covered creation during
  the catalog read; it now uses capture time rather than the earlier poll start
  as its creation upper bound. Old sessions, unknown clocks and pre-creation fork
  history stay non-live, including with legacy cursors.
- Memory regression: **223 passed**. Typecheck, the direct-call guard and focused
  live-test ESLint passed. Focused Prettier and `git diff --check` passed. Memory
  `.mjs` files are not included in the repository's TypeScript ESLint project;
  that command reports a parser-project error rather than a product lint finding.
- Real Azure acceptance: **1 passed**, 2.9-minute test / 3.2-minute total. Both
  general conversations were fresh and had exactly one raw user message. The
  second was created after actual cooldown expiry. Both card/direct-message pairs
  completed while their general conversations were still running behind the
  request gate; the genuine general answers completed after release. Two parsed
  proactive inputs had no general/Micho-answer field. All ten real provider
  requests succeeded with response IDs, with no forwarding failures or retries.
- The original test binding/manual baseline remained; telemetry was zero. New
  synthetic evidence is in `.pr/micho-first-question-actions/acceptance.json`,
  `acceptance.png` and `acceptance-summary.json`, without replacing earlier ledgers.
  Isolated ports 24600–24604 were released and the temporary model credential was
  removed. The formal stack was not restarted and its database was not changed.

### User-question triggers and removal of chat supplements (2026-12-13)

This phase supersedes the earlier completed-exchange/50-percent policy. A complete
live question to a general Agent triggers one proactive task when ready. It does
not wait for or use the general answer. Every new card has one guaranteed direct
assistant-message outbox, with matching public text and UUID. Assistant completion
and cooldown expiry alone do not create new contact.

The supplement renderer/hook, settings/translation keys, record writers, schema
creation and response/feedback API were removed. Existing databases are not opened
or destructively migrated by the implementation agent. Proactive history context
now reads the authorized Micho timeline and does not expose private model
classifications through reader MCP. Direct relationship grading, explicit cooldown
commands, original chat/persona, manual-score epochs and branch continuity remain.

- New tests first failed for early user triggers, persisted answer-free retries,
  guaranteed delivery and the two-control settings UI; they then passed. Same-
  revision user capture promotion is covered without marking the general turn
  complete. Retired response routes return 404 without changing memory.
- Memory regression: **220 passed**. Eight focused frontend/API files:
  **71 passed**. Typecheck and application/library builds passed; translation
  coverage passed. Focused ESLint had no errors (existing virtual-list warnings
  remain). A delayed-consumer regression also ensures questions submitted during
  cooling cannot become fresh contact merely because processing happens later.
- Real Azure full-stack acceptance: **1 passed**, 3.7-minute test / 4.0-minute
  total. The observer held the synthetic general request while forwarding Micho's
  request to the real provider. The card and direct message were validated while
  the general conversation was still running; it then completed after release.
  Two cards and two matching assistant messages were generated. All three parsed
  proactive inputs (including a retry) had no main/micho-answer field. There were
  12 forwarding attempts, 11 genuine successful Azure responses with response IDs,
  and one forwarding 502 followed by a failed internal execution; the already-
  triggered pending action retried and recovered. This is not a zero-failure claim.
- Same binding, manual baseline and raw direct user turns were preserved; telemetry
  stayed at zero. Inspected synthetic evidence is in
  `.pr/micho-user-question-actions/acceptance.json`, `acceptance.png` and
  `acceptance-summary.json`. Isolated ports 24600–24604 were released and copied
  model credentials were removed. No formal stack restart, pairing, score write or
  history migration was performed. Earlier acceptance below is historical only.

- New behavior tests were first run against the missing personality worker and
  failed, then exercised the implementation through the real Memory store.
- Initial targeted backend run: 51 tests passed, covering existing storage/HTTP
  boundaries plus independent permissions, dynamic cooldown exception, bounded
  direct-chat growth, restart, stale decisions, feedback and isolated care.
- Initial settings/profile run: 12 tests passed, including only three controls,
  read-only closeness, persona round trip, timezone errors/retry, backend identity,
  and independent card feedback.
- Initial application build passed. Final type/lint, expanded regression and
  real-model verification are recorded below; these initial
  checks are not a claim of a green full repository suite or live success.

### Personality-phase verification (before default 60 and editable anchors)

- `npm test --workspace=@openhands/agent-memory`: **176 passed, 0 failed**.
- Focused Vitest across seven settings/profile/message/binding/root/API-guard
  files: **69 passed, 0 failed**. The generic profile file's other 28 cases stayed
  green alongside its new Micho-routing case.
- `npm run typecheck`, `npm run build`, `npm run build:lib`: passed. Focused
  frontend ESLint passed for 16 changed source files. Translation completeness
  passed for every supported locale; changed Memory modules passed Node syntax
  checks as well as the package tests.
- **Real-model E2E passed:** Agent Server's released local-stack path, real
  Memory, static Canvas and system Chrome using the authorized Azure
  `gpt-5.6-luna` profile. The test reported **1 passed**, a 1.8-minute test body
  and 2.2-minute total. It exercised the three controls, direct chat, actual
  model-based positive closeness (bounded to one point), six-dimensional display,
  independent supplementation with care disabled, and independent care with
  supplements disabled. It verified feedback dismissal, page reload, the same
  direct-chat destination and absence of cross-agent/internal-task content in
  the direct transcript. The analytics guard recorded zero requests.
- The first live attempt exposed the SDK's actual settings contract: internal
  instructions must be in `agent_context.system_message_suffix`, not an ignored
  top-level property. That was corrected and given a contract regression check;
  model parsing was not relaxed. An overly frequent test query hit the existing
  Memory request limit; test polling was reduced, not the production limit. A
  later attempt needed click-and-await for asynchronously saved controlled
  checkboxes; assertions and contact policy were retained.
- Authentic synthetic-only screenshots are under
  `test-results-micho-live/micho-companion-Micho-resu-b07eb-copying-cross-agent-history/`:
  `micho-settings-enabled.png`, `micho-personality.png`, `micho-supplement.png`,
  `micho-care-card.png`, and `micho-direct-chat.png`. In the final run the displayed
  closeness was **0.5/100**, generated from the synthetic direct interaction,
  not manually seeded. These local ignored artifacts contain no model key or
  personal conversation. The artifact names are reused by the editable-anchor
  follow-up below; 0.5 is the earlier phase's result, not its current default.
- After E2E, ports **24200–24204 had no listeners** and no copied
  `authorized-profile.json` remained. The existing host stack was not restarted
  or stopped. No dependency or existing user-chat mutation was used to obtain
  the result.

The full repository test/lint baseline was not rerun for this change and is not
claimed green. Clinical/emotional accuracy, long-term calibration and live
Cloud/installed-Electron coverage are not established by this smoke. The existing
bound-chat condenser/hot-prompt upgrade still requires an SDK contract; this
change preserves that chat rather than pretending a new profile updates it.

### Default-60 and editable-anchor verification (2026-12-13)

- The new default/baseline and anchor tests first failed against the preceding
  implementation (`0 != 60`, and unsupported anchor settings), then passed
  through the actual Memory store after implementation.
- `npm test --workspace=@openhands/agent-memory`: **185 passed, 0 failed**.
  Added coverage includes six-dimensional initialization at 60 without fabricated
  interaction, legacy assessed values and retraction, admin-client persistence,
  unauthorized/invalid edits, full Unicode descriptions, bounded model input,
  null-backend hydration, retracted legacy lower-bound clamping, and independent
  action consent with the already-addressed-need gate retained.
- Latest focused Vitest across seven frontend/API-guard files: **81 passed,
  0 failed**. Anchor drafts survive toggle saves and failed saves; blank
  descriptions are rejected and the form does not change scores or consent.
- Typecheck, application build and library build passed. Latest focused frontend
  ESLint passed for all 14 changed non-test TypeScript source files; Node syntax
  checks passed for 16 Memory
  modules, and translation completeness passed. Dependencies were unchanged.
- **Real-model E2E passed:** **1 passed**, with a **1.7-minute** test body and
  **2.0-minute** total, using the authorized Azure `gpt-5.6-luna` profile and
  released Agent Server 1.66.0 through the production static launcher. The UI
  saved a custom 60-point description and its Memory round trip matched.
  Authentic direct interaction raised closeness from **60 to 60.5**, within the
  unchanged **greater than 60 and no greater than 61** assertion. The model's
  reason explicitly referenced the 60-point anchor. Independent supplements
  worked with care disabled; a care card worked with supplements disabled.
  Feedback paused contact without changing closeness, direct history remained
  isolated, and the telemetry guard recorded zero requests.
- The current screenshots in the directory listed above show all three anchors
  with the custom 60-point description (`micho-closeness-anchors.png`), the actual
  **60.5** score and six dimensions (`micho-personality.png`), and independent
  care (`micho-care-card.png`). These were inspected after the successful run;
  they are not the earlier default-zero artifacts.
- Cleanup confirmed **no listeners on 24200–24204** and no temporary
  `micho-model-*` directory or `authorized-profile.json` copy remained. The
  existing host stack and user conversations were not restarted, replaced or
  edited. Changes remain local and uncommitted; they are not deployed to that
  running service.
- Earlier follow-up attempts failed: first a case-sensitive Save button locator,
  then two inconsistent model decisions about independent care permissions and
  whether the emotional need was already addressed. The locator was corrected;
  action-channel and addressed-need definitions were clarified in the internal
  model instructions. Permission, evidence, cooldown, scoring and transcript
  isolation checks were not relaxed to obtain a pass.

### Explicit user score control (follow-up)

- The prior preserve-legacy-score migration remains automatic; it is not a
  session-hot-update limitation. An explicit settings action now lets the user
  choose any value from 0 to 100, including 60, for the existing relationship.
  The initial new-relationship default remains 60.
- Memory validates admin authority, bound backend/profile/conversation identity,
  score range and expected state revision. A manual write advances the revision,
  so an in-flight assessment cannot overwrite it. Drafts survive failures and
  revision conflicts; cancel does not write. Cloud/foreign bindings cannot edit.
- `baselineDimensions`, a score epoch and the last manual choice live in the
  existing personality state. Earlier timeline evidence remains intact but its
  dimension deltas do not get applied again to the new baseline during rebuilds.
  New assessments have the current epoch; source retraction/feedback/restart
  preserve the manual baseline. Existing positive-growth allowance is not reset.
  Manual values do not constitute trust evidence or grant contact permissions.
- Single-message deletion is **blocked by the canonical backend contract**.
  Read-only inspection of the running Agent Server 1.66.0 OpenAPI confirmed
  `GET /api/conversations/{conversation_id}/events/{event_id}` and event
  GET/POST/batch routes, but no DELETE for a message/event. The published
  `ConversationClient` and `RemoteEventsList` likewise have no single-message
  delete method. Navigate/fork retain originals and are not deletion. The user
  selected individual-message deletion, not deleting the whole conversation;
  no hide-only substitute or whole-chat deletion was added or executed.
- The missing writer and missing UI control were first exercised by failing
  focused tests. Final verification: **189 Memory tests passed**, **83 tests in
  seven frontend/API-guard files passed**, typecheck/application/library builds
  passed, and focused ESLint passed for **16 changed frontend source files**.
  Translation completeness and diff/syntax/credential-shape checks passed;
  dependencies and SDK pins were unchanged. The full repository suite was not
  rerun. The earlier real-model smoke is historical evidence, not a live pass
  for this explicit user-write feature.
- No existing user score, message, binding or runtime was modified for this
  follow-up. Tests used synthetic fixtures. Changes are uncommitted and not
  deployed to the existing running stack.

### Micho branch adoption (follow-up)

- The user's confirmed request adds a narrowly scoped exception to permanent
  binding: a verified branch of the current Micho chat can become the direct
  relationship destination. Opening unrelated profile conversations does not
  silently replace it. Message deletion remains deferred at the user's request.
- On a successful fork, Canvas verifies the captured Local backend, stable Micho
  profile and a shared canonical SystemPromptEvent ID, then migrates while the
  reader still views the source. If the reader navigated away, it only links the
  fork; a backend switch pins that link to the source owner. No global headers,
  direct REST reimplementation or new Agent Server contract was introduced.
- An existing verified branch shows **Use this branch as Micho chat**. This
  explicit action can retry a failed migration without creating another fork.
  Read-only and other-agent views do not offer adoption. A different conversation
  merely using the same profile but lacking the source root is rejected.
- `POST /companion/session/migrate` is an admin-only atomic compare-and-swap
  between same-backend/profile bindings. It moves the existing personality state
  and timeline projection to the destination key, preserving six dimensions,
  closeness, manual baseline/epoch, timing, feedback and original source references.
  It does not reset to 60, alter settings or rewrite either SDK transcript.
  Destination state conflicts and stale source bindings are rejected; retries to
  the already adopted destination are idempotent. A revision advance invalidates
  old in-flight model work. Copied branch history remains backfill, not new
  relationship evidence; old direct chats no longer update the active relationship.
- This migration **does not refresh persona**. Read-only diagnosis found saved
  profile revision 6 but inspected conversations still at launch revision 1, with
  the older persona in their actual system prompt. Branches inherit that agent
  configuration. Prompt/persona refresh still needs its separate supported SDK
  path; moving relationship ownership must not be presented as that fix.
- Read-only canonical root checks of five previously inspected Micho conversations
  confirmed four shared a SystemPromptEvent ID while one had a different root.
  Only IDs and metadata were inspected, not chat message bodies. This is runtime
  evidence for the lineage check, not a live-model migration test. No actual user
  binding, profile, score or conversation was changed during verification.
- Verification: the missing migration writer first failed focused tests, then
  **193 Memory tests passed**, including restart, manual-score/growth preservation,
  copied-history suppression, old-chat isolation, stale execution rejection,
  destination-state conflicts and due-care continuation. **102 tests in eight
  frontend/API-guard files passed**, plus **9 continuity/wrapper tests in two
  files**. Typecheck, application build, library build, translation completeness
  and focused ESLint for **21 changed frontend source files** passed. The full
  repository suite and a new live-model smoke were not run for this follow-up.
  Dependencies and SDK pins are unchanged. Changes remain uncommitted and are
  not deployed to the existing running stack.

### Existing-conversation persona updates (SDK + Canvas follow-up)

- Latest read-only diagnosis found saved profile revision **7**, while the
  inspected conversation still had launch revision **1** and the original
  persona in its effective system context. The issue is configuration not being
  applied to the existing conversation, not an unsuccessful profile save.
- Authorized SDK work is isolated in
  `C:\Users\HP\AppData\Local\Temp\opencode\software-agent-sdk-micho`, based
  on `v1.66.0`, branch `micho-persona-refresh`. No user service was upgraded or
  restarted. `LocalConversation.update_persona()` preserves the agent's model,
  tools and context, original events, branch HEAD and conversation ID. A
  persisted `system_prompt_override` projects the new static prompt into the LLM
  View; canonical historical `SystemPromptEvent` records intentionally stay old.
  Resume, navigation, ordinary forks and condensed views retain the update.
- The public Python and TypeScript remote APIs apply through
  `POST /api/conversations/{id}/persona`. Agent Server also explicitly accepts
  `PersonaUpdate` via the events POST, using a callable discriminator so an
  invalid command cannot fall back to an empty user message. This is a
  configuration command with `run: false`, not an SDK chat event. `None` restores
  the built-in persona. Running, goal-loop and gateway work are rejected with
  409; ACP/inline system prompts are rejected explicitly; unavailable services
  return 503. Persistence failures restore the previous in-memory agent/View.
- Canvas remains compatible with the **published** TypeScript client 1.66.0:
  use its existing `sendEvent` transport only when the server advertises
  `conversation_persona_updates_v1`. Do not pin an unreleased client or invent a
  release version. The global server floor remains unchanged because this is an
  optional, capability-gated feature; the unmodified 1.66.0 server cannot apply
  it. A future released server/client upgrade needs its own version/pin review.
- Saving first preserves unrelated Profile configuration, then applies to the
  Memory-bound and last-viewed chat belonging to the stable Micho profile. It
  does not activate a profile, migrate a binding, change scores/consents or append
  chat turns. Target/backend identity and the returned agent are checked.
  Save failures and saved-but-not-fully-applied failures have distinct localized
  feedback. Drafts survive both; **Apply saved persona to chats** works after a
  reload and retries the saved Profile without another overwrite.
- Verification so far: **193 Memory tests**, **27 focused frontend/API-guard
  tests**, and **126 TypeScript-client tests** passed. Canvas typecheck,
  application/library builds, translation completeness and focused frontend
  ESLint passed. SDK's initial five-file regression had **334 passed**, followed
  by a real HTTP/WebSocket test confirming remote updates, fork inheritance,
  reset and unchanged canonical history. Expanded SDK checks and final real
  Azure-model evidence are recorded next, not inferred from mock tests.
- Expanded SDK regression: **397 passed**, covering state/View caching,
  condensation, event trees, persistence, service admission, routers and public
  OpenAPI. The real HTTP/WebSocket remote persona case passed separately. Every
  modified Python file passed the complete pre-commit gates after formatting.
  Expanded Canvas regression: **81 tests across seven files passed**. The
  regenerated public TypeScript contract, client build and **126 client tests**
  passed; no dependency lock was changed and the authorized credential was
  absent from both repositories' diffs.
- The first full-stack attempt was stopped by an insufficient execution deadline;
  its isolated ports were released and the owner-only credential copy was cleaned
  up during the following run. The next real run passed supplementation/care and
  all in-place-save preservation checks, but its final navigation tried the
  deliberately disabled launch button with analysis off. Use the original chat
  URL for that step; no product permission gate or assertion was weakened.
- A subsequent attempt exposed a test race: terminal status still reflected the
  **previous** finished turn immediately after pressing Enter. The acceptance
  step now waits for a genuine new provider response before checking terminal
  status and its system-context markers. An old finished status is not model
  evidence. This correction changes no product code or acceptance criteria.
- The `verify-agent-server` process-lifecycle driver uses POSIX process groups
  (`os.killpg`) and is not a Windows restart-verification harness. Its feature
  map/driver/fixtures remain unchanged under verification-skill independence.
  Live server-process restart and verification-map coverage for the new route
  require follow-up; persisted reload is covered by SDK tests, not mislabeled as
  a real-process restart. Full repository suites and Cloud/installed-Electron
  verification are not claimed.

#### Final focused real-model acceptance (2026-12-13)

- **`npm run test:e2e:micho:persona`: 1 passed**, **14.2 seconds** test body,
  **32.0 seconds** total. Production static Canvas/Memory/Agent Server used the
  isolated development SDK and authorized Azure `gpt-5.6-luna`, not scripted
  responses. UI first sent a real historical turn, then manually set closeness
  to **77**, saved the new fictional character and applied it to the same chat.
- A genuine Azure **Responses** request returned **200**, with a provider
  response ID and **5,096 input tokens**. Its system context matched only the
  **updated-persona** marker, not the original persona. The visible new answer
  was **Aster-Mira**. This is actual model-request and response evidence, not
  merely profile storage or a changed settings screen.
- Canonical original system-prompt and message records remained unchanged;
  conversation ID, model, tools, binding, complete relationship state and
  timeline were preserved. Closeness stayed **77 → 77**. An ordinary fork
  retained the new configuration and original canonical root ID. Browser reload
  retained the original message. Direct history contained no internal task tag;
  the telemetry guard recorded **zero requests**.
- Evidence and inspected synthetic-only screenshot:
  `test-results-micho-persona/micho-persona-saved-Micho--53e66-manual-closeness-or-history/micho-persona-live.json`
  and `micho-updated-persona.png`. These ignored local artifacts contain no
  provider key. The owner-only forwarding profile copy was deleted; cleanup
  found **no listeners on 24200–24204** and no remaining `micho-model-*` copy.
- The broader companion smoke's last attempt failed waiting for its independent
  supplement card, before reaching persona acceptance. That failure remains
  recorded and is not claimed green. Persona acceptance has a separate fresh
  configuration; the original care/supplement smoke keeps its previous assertions
  and released-client/pinned-server compatibility rather than duplicating the new
  capability requirement in every run.
- Read-only verification-map coverage reports exactly one unowned new route:
  **`POST /api/conversations/{conversation_id}/persona`**. The map is not altered
  by this product change; add its owner in a separate verification-maintenance
  context. Windows map tooling required `PYTHONUTF8=1`.
- **Not deployed:** neither repository's edits were committed/pushed during this
  follow-up. The user's existing Agent Server 1.66.0, profile, score, binding and
  history were not changed or restarted; that running server still lacks the
  new capability until an explicitly authorized upgrade.

### Reusing the verified SDK environment after a failed desktop launch

- Read-only diagnosis of the user's next launch confirmed it selected the local
  SDK, but uvx stalled downloading dependencies. The Agent Server readiness check
  timed out after **600 seconds**, and port 18000 was not listening. Automation
  was alive; its model-price-map warning explicitly retained the local backup.
  Later service output overwrote the desktop's fatal headline, masking the real
  timeout. No transcript or relationship failure was observed or inferred.
- After the user quit, the original ports/processes were confirmed closed.
  A constraints-only attempt was not sufficient: the SDK lock's PostHog 8 pin
  differs from the legacy uvx launch's PostHog 6 constraint, and offline uvx still
  needed registry artifacts. Neither failure changed the committed locks or
  installed the user's formal services.
- `OH_AGENT_SERVER_USE_LOCAL_VENV=1` now explicitly opts a local SDK checkout
  into its installed `.venv` interpreter. It requires
  `OH_AGENT_SERVER_LOCAL_PATH`, fails clearly when that environment is missing,
  and preserves the usual CLI/import-module flags, data paths and process-tree
  shutdown. The default local/git/released commands and automation remain
  unchanged. The SDK's existing frozen environment is reused, not upgraded.
- The three new command-builder cases first failed and then passed. The full
  launcher test file reported **85 passed, 1 skipped**. Typecheck, formatting,
  syntax checks and the real interpreter's help/import probe passed. Additional
  Docker KV tests had unrelated Windows shell-quoting failures; that mixed suite
  is not claimed green.
- **Real isolated acceptance with this exact venv option passed: 1 passed**,
  **43.2-second** test body and **1.0-minute** total. It again verified a real
  updated Azure system context, same conversation/history, fork inheritance,
  manual closeness **77 → 77** and zero telemetry. No formal user service was
  started. `LITELLM_LOCAL_MODEL_COST_MAP=True` uses LiteLLM's supported local
  pricing table to avoid the unrelated startup fetch warning; it does not replace
  model requests or responses.

### Default-agent Windows state-write failure

- The user reported the error only with the default agent. Read-only metadata
  confirmed that the affected conversation uses `Agent`, has **no persona or
  system-prompt override**, seven tool specs and a **608,250-byte** state file.
  The file was not read-only and the user's account had FullControl. This is not
  evidence of a Micho persona-update failure. The specific process holding the
  user's file was not identified; a larger/more frequently written state can
  amplify a Windows read/replace race, but that remains an explanation rather
  than a confirmed lock owner.
- The original SDK writer failed immediately at `os.replace`. A real Windows
  file opened for reading reproduced the same **WinError 5** against synthetic
  `base_state.json`; three transient-error cases and that real-reader recovery
  case first failed against the old implementation.
- The SDK now retries only atomic replacement for Windows error codes **5/32/33**,
  with **1.27 seconds** of total bounded backoff. It reuses the same fully written,
  synced temporary file, never deletes the destination and never retries a user
  message or LLM request. Persistent denials still raise and keep original data;
  unrelated disk errors and non-Windows permission failures are not retried.
  POSIX directory fsync and owner-only temporary-file permissions are retained.
- **26 tests passed, 1 skipped** in atomic-write and durable-state coverage,
  including the canonical default-agent settings/tool path, a real Windows
  read-handle denial, exactly-once message persistence and same-ID reload.
  A separate **real HTTP Agent Server default-agent test passed**, using a large
  synthetic default context and a genuine Windows state-file lock: the message
  POST returned 200, both old and new messages appeared exactly once, and no
  persona override was used. These storage tests make no real-LLM claim.
- The final storage/event/router regression reported **446 passed, 2 skipped**.
  All four modified Python files passed pre-commit; Windows and Linux-platform
  Pyright checks pass for the modified utility and tests. Results are retained
  in local logs.
  Neither the user's conversation files nor the running formal server were
  rewritten/restarted. The already-selected local `.venv` will pick up this code
  on a normal restart; a new install or administrator launch is not required.

## Memory collection and unscheduled-care diagnosis — December 13

Read-only Agent Server/Memory inspection confirmed two separate issues:

- The three most recent test conversations existed in Agent Server but had no
  Memory search hits. The live collector's last successful lease heartbeat was
  `2026-12-13T03:27:12.712Z`. After the restart, the log at local 11:27:45 recorded
  HTTP 404 for an event read of a conversation returned by the catalog. The
  connector classified this as `UNSUPPORTED_SOURCE`; the scheduler then set its
  next due time to infinity. That read works again now, but the running collector
  cannot recover by itself. `/sources` previously discarded the scheduler's
  runtime status and always returned a null error code, hiding the cause.
- Care consent was enabled, but `contactPaused` was true with no active plan or
  next eligible timestamp. The stored timeline and authorized test-chat inspection
  established prior explicit requests for space. Later assessments did not lift
  the pause or schedule care. The UI showed only “Not scheduled”, obscuring the
  distinction. Contact consent is not permission to override that boundary.

The minimal fix retries unsupported reads after 30 seconds, preserving the
committed cursor. The existing managed service passes collector statuses into
the source HTTP view, while durable gaps and uncertainty remain intact after
runtime recovery. The settings UI now gives contact pause precedence over the
ordinary timestamp/no-plan display. No schema, Agent Server contract, dependency,
approval, scoring, binding or model-decision changes are involved.

Verification:

- TDD regressions first failed on permanent retry suppression, hidden HTTP source
  errors and the absent pause indication. They pass after the implementation.
- Memory's complete suite: **196 passed**, including a real local HTTP fixture
  using the published typed client: catalog success → event 404 → recovery without
  restarting the collector or losing its cursor. Source HTTP tests cover error
  visibility, recovery retaining uncertainty, and explicit source disablement.
- Settings page: **21 passed**. Translation generation and all-locale completeness,
  TypeScript, app build and library build pass. Focused TSX ESLint, MJS syntax and
  `git diff --check` pass. Applying the root TypeScript ESLint config to Memory
  `.mjs` files fails because they are outside its configured projects; this is
  not a claim that the full repository lint passed.
- A private stable database/WAL copy passed SQLite integrity validation. Four
  reconciliation batches read the real Agent Server over HTTP and wrote only
  that copy. The first two batches added 8 and 4 messages; all 12 visible messages
  from the latest three test conversations were then indexed (2/2/8). Later
  batches deduplicated existing identities. Relationship state, binding and
  settings remained exactly unchanged. The copy was removed afterward.

This is actual collector/HTTP evidence, **not a new real-model test**: no model
requests were made. No formal service was stopped or restarted, and no live
database was written. The user must restart the source desktop launch to load
the fix. Recovered initial history remains initial/backfill and must not be
replayed into proactive care. The existing pause is intentionally preserved;
new direct interaction can request welcome again through the normal analysis
path, without resetting scores or fabricating a schedule.

## Historical cooldown-only follow-up — December 13

This supersedes the preceding pause/no-plan behavior and diagnosis policy, not
its historical evidence. The user explicitly chose **a mandatory care action at
each expiry**, rather than merely reviewing whether to contact, and specified
**no initial cooldown**. The three opt-ins and source authorization remain intact.

- Enabled care has one timing axis: ready (zero cooldown) or a future deadline.
  The first independent care can run as soon as authorized live evidence is
  available. After that, each valid care result starts the next cooldown. Ordinary
  direct-relationship/answer-supplement assessments can take no immediate action,
  but cannot remove enabled care's deadline. A due `none` result is an explicit
  model failure and retries, not a successful deferral.
- The model must generate fresh independent care content and choose the next
  deadline. Nonempty response, self target, grounded evidence, confidence and
  current permissions remain required. Due care is not a duplicate answer
  supplement, so a completed technical answer alone does not suppress a natural
  check-in. Repeated care uses new plan/event identities and does not change
  relationship scores or insert direct-chat turns. Sudden-change detection cannot
  publish care before its cooldown expires.
- Requests for space, anger and negative card feedback extend cooling instead
  of setting a permanent pause. Feedback on an older card establishes a durable
  minimum for the current plan, not merely that old card's former plan. The UI
  displays the future deadline, no-cooldown readiness, or an explicit disabled
  label; it no longer presents “Not scheduled”/contact-pause as active choices.
- A missing model timestamp preserves a later deadline or uses a conservative
  six-hour recovery interval. Space/negative feedback has a 24-hour minimum, and
  the model's deadline remains within the existing 30-day horizon. Short provider
  retries are followed by bounded six-hour retries instead of cancelling the plan.
  These bounds do not fabricate model responses or expose a fixed frequency UI.
- The store's named `ensureMichoReviewPlan` writer recovers legacy paused/missing
  timers using approved live, post-analysis-watermark references. It preserves
  manual score epochs, baseline, binding, original messages and existing timeline;
  it does not rewrite old decisions to imply they used the new policy. Pure
  initial/backfill/replay/disabled-era history cannot bootstrap care, and revoked
  or deleted evidence cannot be used. There is no schema or Agent Server API change.

Verification and limitations:

- TDD regressions failed first on zero initial cooldown, missing/omitted schedules,
  permanent space pause, legacy recovery, not-now feedback, old-card feedback,
  and cancellation after model failures. The Memory suite passes **204 tests**;
  focused personality coverage passes **39 tests**, covering repeat due care,
  duplicate suppression, timer/feedback restart, stale results and consent loss.
  Recovery also verifies that a legacy pause cannot impose an initial cooldown
  before the first actual care action.
- Settings plus the direct-Agent-Server-call guard pass **23 tests**. TypeScript,
  all-locale i18n generation/completeness, app/library builds and focused frontend
  and live-spec ESLint pass. The display clock is effect-owned and cleans up on
  unmount, rather than calling an impure clock during React render.
- `npm run test:e2e:micho:cooldown` passed twice against the authorized real Azure
  model using a private fresh state directory and ports 24600–24604, with the
  explicit isolated SDK `.venv` override. Both runs displayed no initial cooldown,
  generated one actual independent care card, then retained a longer future
  cooldown after a synthetic angry direct message. The final test body took about
  1.5 minutes (1.9 minutes including the stack). Its seven genuine `/responses`
  requests returned 200 with response IDs; three contained the new internal
  cooldown policy marker in system context. The final model-selected angry
  cooldown was about 176 hours; this is observed output, not a fixed default.
- The final live evidence retains the same binding, manual baseline of 77, no
  internal task turns in the direct transcript and zero telemetry. Metrics and
  the synthetic settings screenshot are under `test-results-micho-cooldown/`.
  Long-time expiry and backend-error recovery are tested with the real Memory
  worker/store and controlled model-service results, not claimed as accelerated
  real-model time. No formal database, scores, binding or service were changed,
  and no independent verification feature map was edited. A normal source desktop
  restart is needed to load the new behavior.

## Current 30-minute persona-action policy — December 13

This replaces the preceding timer-only and multi-hour policy. Earlier passing
tests are historical evidence, not proof of the current requirements.

- A completed general Agent exchange triggers a mandatory card when no cooldown
  remains. Timer ticks never generate fresh contact. Direct Micho assessments
  revise cooldowns in both directions, with a 30-minute upper bound. The first
  default is no cooldown. Permissions and grounded, nonempty public text remain
  mandatory, but low closeness/confidence or an already-answered technical task
  cannot suppress the requested persona action.
- The store reserves one pending action, generates its card, then persists one
  random direct-delivery choice. Card-only and additional-message choices survive
  restart. The independent outbox reuses the card UUID and text. It verifies the
  current source grant, consent, binding, target profile and capability. Consent
  off/on does not resurrect unsent deliveries; negative feedback and moved
  bindings cannot send stale content. Revoked pending evidence cannot permanently
  block a fresh authorized exchange.
- The SDK adds `append_assistant_message(event_id, text)` and
  `POST /api/conversations/{id}/assistant_messages`. The published client's
  `sendEvent` carries the explicitly supported `AssistantMessage` command with
  `run:false`. `conversation_assistant_messages_v1` gates delivery. The SDK emits
  one ordinary public assistant event with a stable UUID, not a user turn or a
  model run. It rejects changed text for that UUID, retries onto another active
  branch, running work, goal/gateway work and ACP-owned transcripts.
- Collector projection keeps `external-assistant:` text searchable but never
  marks it as a completed user exchange or lets it replace the main answer's
  completion marker. Internal analyses stay in isolated execution.

Verification history (final acceptance follows):

- Permission/pending cases were exercised with TDD. The full
  Memory suite passed **225 tests**, including collector-projection and in-flight
  off/on cancellation. The direct HTTP failure/restart
  fixture commits once despite a lost response and verifies no redraw or new
  model call.
- Seven focused Canvas/API files passed **83 tests**. Typecheck, app and library
  builds, all-locale completeness and focused frontend ESLint passed. Full lint
  is **not green**: it reports 40,462 findings, predominantly existing Windows
  line endings across unrelated files. Those files were not bulk-reformatted.
- SDK assistant/router/OpenAPI regression passed **58 tests**. A separate
  seven-test run passed real HTTP/WebSocket delivery, reconnect and duplicate UUID
  checks, local persisted reload, active run/goal/gateway admission, and ACP denial.
  TypeScript client passed **454 tests** and its build. Expanded SDK
  persona/assistant/service/router/OpenAPI coverage passed **216 tests**. Expanded
  product/test Pyright, Ruff, pycodestyle, import-dependency, async-store, secret,
  dynamic-attribute, state-transition and tool-registration checks passed.
- Earlier live Azure attempts were **not passes**. Earlier current-policy
  attempts are **not passes**: one hit shared admin querying limits after a card
  and direct message were actually committed; one was cut off by the tool's
  120-second background deadline; another used an incorrect observer path and
  recorded model-result validation failures. The test now observes the UI's
  actual Memory responses, without a second API poller or relaxed rate limits,
  and requires a genuine new provider response before accepting finished status.
  Prompt clarification removes obsolete scheduled-care/emotional-need wording;
  output validation, permissions and production probability remain intact.
- A later current-policy run passed the first persona card at closeness zero,
  direct one-minute cooldown revision and expiry-without-contact checks, but
  failed waiting for the second card after two model-result validation failures.
  This is not a successful end-to-end run. The worker now reports only failed
  field names, and the prompt requires exact evidence from the top-level current
  user string rather than old context or the main answer. The latest real run is
  pending; no evidence or output gate was weakened.
- Field-only diagnostics later isolated repeated failure to `evidence`, not
  missing public action text. The analyzer now offers bounded, contiguous
  excerpts from the actual current user message as literal evidence candidates.
  These are original data, not inferred emotions or fabricated model decisions;
  the model must select and return a quote, and the unchanged worker validator
  still checks it against the original user text. The internal task comes from
  an allow-listed Memory controller value in system context, separated from
  untrusted user data. A focused analyzer test failed before this change, then
  passed, including rejection of an unknown task before any model execution.
- The next real run generated the card and actually dispatched its assistant
  message, then failed the direct one-minute revision check. Its isolated
  read-only diagnostic showed correctly converted source clocks, but a quoted/
  low-confidence assessment proposed approximately **480 minutes** and was
  capped to 30. The model now selects a relative `cooldownMinutes`, which Memory
  converts from its own clock. A valid, quoted/low-emotion-confidence duration can
  revise timing without changing scoring; an unconfirmed assessment preserves
  existing readiness/cooling instead of creating an arbitrary delay. TDD first
  failed on these cases, then passed, including **15-second** shortening and the
  30-minute cap. The latest complete Memory suite passes **220 tests**; a new real
  run is pending, not claimed green.
- Literal-copy reliability remained inconsistent in another real run. The
  current private model protocol therefore selects `evidenceCandidateIds` from
  the current input's bounded quote table. Only explicitly selected, known IDs
  resolve to their original text; missing, empty or unknown selections are
  rejected, with no default quote or fabricated decision. The canonical evidence
  is still checked against the original current user message before publication.
  Legacy literal output remains supported. TDD failed on the missing reference
  protocol, then passed through the actual analyzer boundary. The newer private
  analyzer version distinguishes reference-selected output for auditability.
- Proactive-off direct assessments cannot seed a future cooldown when the user
  later opts in. That test first failed, then passed with Memory preserving
  readiness while contact is disabled. Current full Memory coverage is
  **221 passed**. The final real reference/duration run is in progress.
- Public documentation is prepared in the separate local `OpenHands/docs`
  checkout at `C:\Users\HP\AppData\Local\Temp\opencode\openhands-docs-micho`,
  on the matching branch. `sdk/guides/convo-public-updates.mdx` documents both
  capability-gated APIs, public-text-only append, stable UUID retries, branch
  conflicts, persistence and admission restrictions. Navigation JSON, two Python
  examples and two internal links validate. Mintlify rendering is not verified;
  no documentation or product PR was opened or pushed.
- No formal service, user database, binding, score or permission was changed.
  No dependency pins, production clock, independent verification map, commit or
  push was changed. The independent Windows process-restart driver and feature
  owner coverage remain follow-up gaps, not inferred from persisted reload tests.

### Final acceptance with explicit user timing and stable bindings

- Repeated real runs exposed model omissions of an explicit one-minute request.
  Memory now owns a narrow direct-chat user-setting path independently of model
  grading. A separate `cooldown` event records the real request, not a fabricated
  model assessment. Its source is revalidated at the sole store writer. Repeated
  grading, quotation, other agents, disabled contact and later opt-in are covered.
  Fifteen seconds, zero/ready and the 30-minute cap are also tested. The three
  new behavioral cases failed first, then passed. The real HTTP admin-client view
  accepts the new kind and proves timing survives failed grading without scoring.
- A real test also exposed same-ID reopens rewriting `binding.updatedAt` and
  invalidating model work. Same backend/profile/conversation writes are now
  idempotent and retain that timestamp. Actual hydration and branch changes still
  migrate ownership. A focused in-flight test failed first, then passed.
- Screenshot inspection caught a public card confusing the internal JSON
  container/truncation with user data. The input boundary is now explicit and
  the live test rejects that leak for ordinary folder-management topics. Genuine
  public replies remain persona-led; internal assessments stay separate.
- **Final real Azure E2E: 1 passed**, about **2.9 minutes** test body and
  **3.1 minutes** total, using the production static stack, isolated SDK checkout,
  real Memory and system Chrome. It observed two persona cards at low closeness,
  an explicit one-minute user cooldown, no fresh contact on expiry alone, then
  the next general exchange triggering the second card. Both production-random
  choices selected additional delivery in this run: **two assistant messages**
  with the exact card UUID/text, no fabricated user envelopes or direct-model
  reruns. This sample is not a statistical estimate of the 50% rate.
- All **12 genuine Azure `/responses` requests returned 200 with response IDs**.
  Two included the trusted `proactive_action` task and **Nero-QA** persona in
  system context; the direct-chat request also carried the saved persona. The
  last run logged no model validation errors. Binding including its timestamp,
  manual baseline **0**, original direct user turns and transcript isolation
  passed; telemetry requests were **zero**. The reported 1.12 minutes from user
  send to deadline includes normal main-answer/collection latency; the accepted
  user setting itself is one minute.
- Final artifacts are preserved in `.pr/micho-persona-actions/acceptance-final.json`
  and `acceptance-final.png`. The screenshot was inspected: its public action
  comments on folder organization, not internal JSON or grading. An earlier clean
  card-only pass is retained separately as `acceptance-1.*`; subsequent failures
  above are not hidden or mislabeled as passes.
- **225 Memory tests passed**. Seven focused frontend/API files passed **83
  tests**, with settings/API guard **23 tests** rerun after the new kind.
  Typecheck, application/library builds, translation completeness, focused
  TypeScript ESLint and diff/syntax checks passed. The recorded SDK **216-test**
  regression, client **454-test** regression, real HTTP/WS append/reconnect and
  Python gates remain valid; SDK/dependency pins were not changed.
- Full repository lint is still not green (the unrelated formatting/line-ending
  baseline above), and the complete root test suite was not claimed green. Live
  runs also recorded temporary Memory 429 responses during repeated full-page
  setup; limits were not relaxed. Windows real-process restart/verification-map
  ownership and Mintlify rendering remain follow-up gaps. None is presented as
  passing evidence for this change.
- Cleanup confirmed no listeners on **24600–24604** and no remaining temporary
  `private-model.json` copies. The formal host stack was never stopped/restarted;
  its scores, permissions, binding, model profile and conversations were not
  changed. All product/docs changes remain local, uncommitted and unpushed. Use
  the source desktop launch with the authorized local SDK checkout to load the
  implementation; an older installed package does not contain these capabilities.
