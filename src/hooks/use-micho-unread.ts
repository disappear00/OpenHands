import { useCallback, useEffect, useMemo } from "react";
import { useNavigation } from "#/context/navigation-context";
import { useMemoryCareIntents } from "#/hooks/query/use-memory-companion";
import { useMichoReadStore } from "#/stores/micho-read-store";

export function useMichoUnread(conversationId?: string | null) {
  const { currentPath } = useNavigation();
  const dispatched = useMemoryCareIntents("dispatched");
  const readIntentIds = useMichoReadStore((state) => state.readIntentIds);
  const saveRead = useMichoReadStore((state) => state.markRead);
  const intentIds = useMemo(
    () =>
      dispatched.data
        ?.filter(
          (intent) =>
            !intent.conversationId || intent.conversationId === conversationId,
        )
        .map((intent) => intent.id) ?? [],
    [dispatched.data, conversationId],
  );

  const markRead = useCallback(() => {
    if (conversationId && intentIds.length) saveRead(conversationId, intentIds);
  }, [conversationId, intentIds, saveRead]);

  useEffect(() => {
    const markVisibleRead = () => {
      if (
        conversationId &&
        currentPath === `/conversations/${conversationId}` &&
        document.visibilityState === "visible"
      )
        markRead();
    };
    markVisibleRead();
    document.addEventListener("visibilitychange", markVisibleRead);
    return () =>
      document.removeEventListener("visibilitychange", markVisibleRead);
  }, [conversationId, currentPath, markRead]);

  return {
    hasUnread: Boolean(
      conversationId &&
      intentIds.some((id) => !readIntentIds[conversationId]?.includes(id)),
    ),
    markRead,
  };
}
