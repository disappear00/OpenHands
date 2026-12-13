import { ConversationClient } from "@openhands/typescript-client/clients";
import type { MichoSessionBinding } from "@openhands/agent-memory";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import { getMemoryServiceClient } from "./memory-service.api";

/** Adopt only a verified branch of the same Micho, never an unrelated profile chat. */
export async function adoptMichoBranch({
  from,
  conversationId,
  owner,
  canContinue = () => true,
}: {
  from: MichoSessionBinding;
  conversationId: string;
  owner: ReturnType<typeof getActiveBackend>;
  canContinue?: () => boolean;
}) {
  const assertOwner = () => {
    const active = getActiveBackend();
    if (
      !canContinue() ||
      owner.backend.kind !== "local" ||
      active.backend.kind !== "local" ||
      active.backend.id !== owner.backend.id ||
      active.orgId !== owner.orgId ||
      (active.backend.connectionRevision ?? 0) !==
        (owner.backend.connectionRevision ?? 0) ||
      from.backendId !== owner.backend.id ||
      conversationId === from.conversationId ||
      !conversationId ||
      conversationId.startsWith("task-")
    )
      throw new Error("Micho branch owner changed.");
  };
  assertOwner();
  const client = new ConversationClient(
    getAgentServerClientOptions({
      host: owner.backend.host,
      apiKey: owner.backend.apiKey ?? "",
    }),
  );
  const target = await client.getConversation(conversationId);
  assertOwner();
  if (
    target.id !== conversationId ||
    target.launched_agent_profile?.agent_profile_id !== from.profileId
  )
    throw new Error("Micho branch profile changed.");
  const roots = await client.searchEvents(from.conversationId, {
    kind: "SystemPromptEvent",
    limit: 1,
    sort_order: "TIMESTAMP",
  });
  assertOwner();
  const root = roots.items[0];
  if (!root?.id || root.kind !== "SystemPromptEvent")
    throw new Error("Micho branch origin is unknown.");
  const sharedRoot = await client.getEvent(conversationId, root.id);
  assertOwner();
  if (sharedRoot.id !== root.id || sharedRoot.kind !== "SystemPromptEvent")
    throw new Error("Micho branch origin changed.");
  return getMemoryServiceClient().migrateMichoSession({
    from,
    to: {
      ...from,
      conversationId,
      updatedAt: new Date().toISOString(),
    },
  });
}
