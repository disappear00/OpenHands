import { MemoryError } from "../client.mjs";
import { isConversationWorkspaceApproved } from "../path-authorization.mjs";

const STREAM = "agent-server-reconcile";
const BACKOFF = [5000, 10000, 30000];

/** One scheduler owns transient source status; store owns committed watermarks. */
export function startCollectors({
  sources,
  store,
  connectors,
  intervalMs = 5000,
  signal,
}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1)
    throw new MemoryError("VALIDATION");
  const control = new AbortController();
  const states = new Map();
  const cancel = () => control.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  function status(source) {
    const fingerprint = JSON.stringify(source);
    let state = states.get(source.id);
    if (!state || state.fingerprint !== fingerprint) {
      state = {
        fingerprint,
        nextDue: 0,
        failures: 0,
        view: {
          sourceId: source.id,
          state: source.enabled ? "ready" : "paused",
          lastSyncAt: null,
          lastErrorCode: null,
          outstandingReportIds: [],
        },
      };
      states.set(source.id, state);
    }
    return state;
  }
  async function run(source, state) {
    const started = Date.now();
    state.view.state = "syncing";
    try {
      const connector =
        connectors instanceof Map
          ? (connectors.get(source.id) ?? connectors.get(source.kind))
          : (connectors[source.id] ?? connectors[source.kind]);
      if (typeof connector !== "function")
        throw new MemoryError("UNSUPPORTED_SOURCE");
      const batch = await connector({
        source,
        cursor: store.getCursor(source.id, STREAM),
        signal: control.signal,
        getCurrentSource: () => store.getSource(source.id),
      });
      if (control.signal.aborted) return;
      const current = store.getSource(source.id);
      if (!current?.enabled) throw new MemoryError("FORBIDDEN");
      for (const conversation of batch.conversations) {
        if (
          !isConversationWorkspaceApproved(current, conversation.cwd) ||
          (conversation.scopeMapping === "project" &&
            !current.allowedProjects.includes(conversation.projectId)) ||
          (conversation.scopeMapping === "personal" && !current.allowPersonal)
        )
          throw new MemoryError("FORBIDDEN");
      }
      store.ingest(source.id, batch);
      const now = Date.now();
      for (const conversation of batch.conversations) {
        if (!store.getConversation(source.id, conversation.sessionId)) continue;
        const segment = batch.segments.find(
          (item) => item.sessionId === conversation.sessionId,
        );
        if (segment)
          store.registerCaptureLease({
            sourceId: source.id,
            sessionId: conversation.sessionId,
            captureEpochId: segment.captureEpochId,
            lastHeartbeatAt: now,
            expiresAt: now + 15000,
          });
      }
      state.failures = 0;
      state.nextDue = started + intervalMs;
      state.view = {
        ...state.view,
        state: batch.syncState ?? "ready",
        lastSyncAt: new Date(now).toISOString(),
        lastErrorCode: null,
      };
    } catch (error) {
      if (control.signal.aborted) return;
      const code = error instanceof MemoryError ? error.code : "UNAVAILABLE";
      state.view.state =
        code === "UNSUPPORTED_SOURCE" ? "unsupported" : "unavailable";
      state.view.lastErrorCode = code;
      // A catalogued conversation can briefly return 404 during server startup.
      // An unsupported read must not disable collection forever.
      state.nextDue =
        code === "UNSUPPORTED_SOURCE"
          ? Date.now() + BACKOFF.at(-1)
          : Date.now() +
            BACKOFF[Math.min(state.failures++, BACKOFF.length - 1)];
    }
  }
  function wait(ms) {
    return new Promise((resolve) => {
      if (control.signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        control.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      control.signal.addEventListener("abort", done, { once: true });
    });
  }
  const loop = (async () => {
    while (!control.signal.aborted) {
      const configs = typeof sources === "function" ? sources() : sources;
      const current = [
        ...new Map(
          configs.map((source) => [
            source.id,
            store.getSource(source.id) ?? source,
          ]),
        ).values(),
      ];
      const jobs = current.filter((source) => {
        const state = status(source);
        if (!source.enabled) {
          state.view.state = "paused";
          return false;
        }
        return state.nextDue <= Date.now();
      });
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(2, jobs.length) }, async () => {
          while (next < jobs.length && !control.signal.aborted) {
            const source = jobs[next++];
            await run(source, status(source));
          }
        }),
      );
      if (control.signal.aborted) break;
      const due = current
        .filter((source) => source.enabled)
        .map((source) => status(source).nextDue - Date.now());
      await wait(Math.max(1, Math.min(intervalMs, ...due)));
    }
  })();
  return {
    async stop() {
      cancel();
      signal?.removeEventListener("abort", cancel);
      await loop;
    },
    statuses() {
      return [...states.values()].map((state) => structuredClone(state.view));
    },
  };
}
