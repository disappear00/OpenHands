import { inQuietHours, normalizeCompanionSettings } from "./companion.mjs";
import { createMichoCarePrompt } from "./care-prompt.mjs";
import { localDay } from "./temporal-context.mjs";
import { MemoryError } from "../client.mjs";
import { authorizeConversation } from "../search.mjs";

/** Card publication and the persisted 50% direct-message outbox are separate. */
export function createMichoDirectDispatcher({
  store,
  client,
  server,
  now = () => Date.now(),
  signal,
  accessProvider,
}) {
  async function processOne() {
    if (signal?.aborted) return { status: "disabled" };
    const job = store.claimMichoDirectMessage({ now: now() });
    if (!job) return { status: "idle" };
    try {
      const info = await server.getServerInfo();
      if (!info.capabilities?.includes("conversation_assistant_messages_v1"))
        throw new MemoryError("UNSUPPORTED_SOURCE");
      const target = await client.getConversation(
        job.destination.conversationId,
      );
      if (
        target.id !== job.destination.conversationId ||
        target.launched_agent_profile?.agent_profile_id !==
          job.destination.profileId
      )
        throw new MemoryError("CONFLICT");
      if (signal?.aborted || !store.checkMichoDirectMessage(job)) {
        store.finishMichoDirectMessage({
          ...job,
          status: "cancelled",
          now: now(),
        });
        return { status: "cancelled" };
      }
      // Recheck the managed reader grant immediately before delivery.
      if (accessProvider)
        for (const ref of [job.userRef, job.answerRef].filter(Boolean))
          authorizeConversation(
            store,
            accessProvider(),
            ref.sourceId,
            ref.sessionId,
          );
      await client.sendEvent(
        job.destination.conversationId,
        {
          kind: "AssistantMessage",
          event_id: job.eventId,
          text: job.text,
          run: false,
        },
        { run: false },
      );
      store.finishMichoDirectMessage({
        ...job,
        status: "dispatched",
        now: now(),
      });
      return { status: "dispatched", id: job.id };
    } catch (error) {
      const code = error instanceof MemoryError ? error.code : "UNAVAILABLE";
      const status = ["FORBIDDEN", "UNAUTHORIZED"].includes(code)
        ? "cancelled"
        : "failed";
      store.finishMichoDirectMessage({
        ...job,
        status,
        now: now(),
        code,
      });
      return { status, id: job.id };
    }
  }
  return Object.freeze({ processOne });
}

/** Sends only queued, authorized care intents to the explicitly bound Micho conversation. */
export function createCareDispatcher({
  store,
  client,
  now = () => Date.now(),
  consumerId = "micho-dispatch-v1",
  leaseMs = 15000,
}) {
  if (
    !store ||
    typeof store.claimCareIntents !== "function" ||
    !client ||
    typeof client.sendEvent !== "function"
  )
    throw new TypeError(
      "Care dispatcher requires a store and conversation client",
    );

  async function processOne() {
    const binding = store.getMichoSession();
    if (!binding) return { status: "unbound" };
    const current = now();
    const settings = normalizeCompanionSettings(store.getCompanionSettings());
    if (!settings.analysisEnabled || !settings.proactiveContactEnabled)
      return { status: "disabled" };
    if (settings.inlineCompanionEnabled) return { status: "disabled" };
    if (inQuietHours(current, settings.quietHours, settings.timeZone))
      return { status: "quiet_hours" };
    if (
      !store
        .listCareIntents()
        .some((intent) => ["queued", "processing"].includes(intent.status))
    )
      return { status: "idle" };
    const dispatched = store.listCareIntents({ status: "dispatched" });
    if (
      dispatched.some(
        (intent) =>
          current - Date.parse(intent.createdAt) < settings.cooldownMs,
      )
    )
      return { status: "cooldown" };
    const today = localDay(current, settings.timeZone);
    if (
      dispatched.filter(
        (intent) =>
          localDay(Date.parse(intent.createdAt), settings.timeZone) === today,
      ).length >= settings.dailyLimit
    )
      return { status: "daily_limit" };
    const [job] = store.claimCareIntents({
      consumerId,
      now: now(),
      leaseMs,
      limit: 1,
    });
    if (!job) return { status: "idle" };
    try {
      const message = store.getMessage(job.intent.ref);
      const observation = store
        .listEmotionObservations({ status: "active" })
        .find((item) => item.id === job.intent.observationId);
      if (
        !message ||
        message.role !== "user" ||
        !observation ||
        Date.parse(observation.expiresAt) <= current
      ) {
        store.finishCareIntent({
          consumerId,
          intentId: job.intent.id,
          leaseId: job.leaseId,
          status: "cancelled",
          now: now(),
        });
        return { status: "cancelled", reason: "message_unavailable" };
      }
      await client.sendEvent(
        binding.conversationId,
        {
          role: "user",
          content: [
            { type: "text", text: createMichoCarePrompt(message.text) },
          ],
        },
        { run: true },
      );
      store.finishCareIntent({
        consumerId,
        intentId: job.intent.id,
        leaseId: job.leaseId,
        status: "dispatched",
        conversationId: binding.conversationId,
        now: now(),
      });
      return {
        status: "dispatched",
        intentId: job.intent.id,
        conversationId: binding.conversationId,
      };
    } catch (error) {
      store.finishCareIntent({
        consumerId,
        intentId: job.intent.id,
        leaseId: job.leaseId,
        status: "failed",
        now: now(),
      });
      throw error;
    }
  }

  return Object.freeze({ processOne });
}
