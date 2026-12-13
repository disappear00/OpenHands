import { MemoryError } from "../client.mjs";
import { authorizeConversation } from "../search.mjs";
import { michoWorkingDirectory } from "./working-directory.mjs";

const CARD_TAG = "michocard";

/** A user click, never the managed timer, opens a normal profile-based chat. */
export function createMichoCardChat({
  store,
  client,
  server,
  accessProvider,
  signal,
}) {
  const opening = new Map();
  async function openOnce(eventId, identity) {
    const event = store.prepareMichoCardChat(eventId, identity);
    const recheck = () => {
      if (signal?.aborted) throw new MemoryError("UNAVAILABLE");
      const latest = store.prepareMichoCardChat(eventId, identity);
      if (accessProvider)
        for (const ref of [latest.userRef, latest.answerRef].filter(Boolean))
          authorizeConversation(
            store,
            accessProvider(),
            ref.sourceId,
            ref.sessionId,
          );
    };
    const conversationId = event.chat.conversationId;
    try {
      recheck();
      if (event.chat.status !== "ready") {
        const info = await server.getServerInfo();
        if (!info.capabilities?.includes("conversation_assistant_messages_v1"))
          throw new MemoryError("UNSUPPORTED_SOURCE");
      }
      recheck();
      let conversation;
      try {
        conversation = await client.getConversation(conversationId);
      } catch (error) {
        if (error?.status !== 404 && error?.response?.status !== 404)
          throw error;
        // Deleting an already-opened card chat is intentional. Do not resurrect it.
        if (event.chat.status === "ready") throw new MemoryError("CONFLICT");
        const directory = michoWorkingDirectory(store, event.userRef);
        recheck();
        conversation = await client.createConversation({
          conversation_id: conversationId,
          agent_profile_id: identity.profileId,
          workspace: { kind: "LocalWorkspace", working_dir: directory },
          tags: { [CARD_TAG]: event.id },
          autotitle: false,
          worktree: false,
        });
      }
      if (
        conversation.id !== conversationId ||
        conversation.launched_agent_profile?.agent_profile_id !==
          identity.profileId ||
        conversation.tags?.[CARD_TAG] !== event.id
      )
        throw new MemoryError("CONFLICT");
      recheck();
      // No initial user turn runs autotitle. Persist a bounded public-card
      // preview via the existing metadata API, also repairing an untitled chat
      // recovered after an interrupted open. Never replace a user-set title.
      if (!conversation.title?.trim()) {
        const characters = Array.from(
          event.response.replace(/\s+/gu, " ").trim(),
        );
        const title =
          characters.length > 60
            ? `${characters.slice(0, 59).join("")}…`
            : characters.join("");
        await client.updateConversation(conversationId, { title });
        recheck();
      }
      if (event.chat.status !== "ready")
        await client.sendEvent(
          conversationId,
          {
            kind: "AssistantMessage",
            event_id: event.id,
            text: event.response,
            run: false,
          },
          { run: false },
        );
      recheck();
      store.finishMichoCardChat(eventId, "ready");
      return {
        conversationId,
        backendId: identity.backendId,
        profileId: identity.profileId,
      };
    } catch (error) {
      if (event.chat.status !== "ready")
        store.finishMichoCardChat(eventId, "failed");
      throw error;
    }
  }
  return Object.freeze({
    open(eventId, identity) {
      // Validate ownership even when another tab has an in-flight request.
      store.prepareMichoCardChat(eventId, identity);
      if (!opening.has(eventId))
        opening.set(
          eventId,
          openOnce(eventId, identity).finally(() => opening.delete(eventId)),
        );
      return opening.get(eventId);
    },
  });
}
