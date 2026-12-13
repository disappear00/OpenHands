import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { CareFeedback } from "@openhands/agent-memory";
import { useMichoPersonality } from "#/hooks/query/use-micho-personality";
import { useMemoryCompanionSettings } from "#/hooks/query/use-memory-companion";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";
import { I18nKey } from "#/i18n/declaration";
import { NavigationLink } from "#/components/shared/navigation-link";

export default function MichoCareNotifications() {
  const { t } = useTranslation("openhands");
  const view = useMichoPersonality();
  const settings = useMemoryCompanionSettings();
  const client = useQueryClient();
  const feedback = useMutation({
    mutationFn: ({ id, value }: { id: string; value: CareFeedback }) =>
      getMemoryServiceClient().provideMichoFeedback(id, value),
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.root(MEMORY_INSTANCE_ID),
      }),
    meta: { disableToast: true },
  });
  const care =
    settings.data?.analysisEnabled &&
    settings.data.proactiveContactEnabled &&
    !settings.isError
      ? view.data?.timeline.find(
          (event) =>
            event.kind === "care" &&
            event.status === "generated" &&
            event.response &&
            !event.feedback,
        )
      : undefined;
  if (!care || !view.data?.binding) return null;
  return (
    <aside
      aria-label={t(I18nKey.MICHO$CARE_CARD)}
      className="fixed bottom-4 right-4 z-40 w-80 max-w-full rounded-lg border border-border-input bg-surface p-4 shadow-lg"
    >
      <h2 className="text-sm font-semibold">{t(I18nKey.MICHO$CARE_CARD)}</h2>
      <p role="status" className="mt-2 whitespace-pre-wrap text-sm">
        {care.response}
      </p>
      {care.directDelivery &&
        ["pending", "sending", "failed", "dispatched"].includes(
          care.directDelivery.status,
        ) && (
          <p className="mt-2 text-xs text-acp-settings-muted">
            {t(
              care.directDelivery.status === "dispatched"
                ? I18nKey.MICHO$DIRECT_MESSAGE_SENT
                : care.directDelivery.status === "failed"
                  ? I18nKey.MICHO$DIRECT_MESSAGE_FAILED
                  : I18nKey.MICHO$DIRECT_MESSAGE_PENDING,
            )}
          </p>
        )}
      <div className="mt-3 flex flex-wrap gap-3 text-xs">
        <NavigationLink
          to={`/conversations/${view.data.binding.conversationId}`}
          onClick={() => feedback.mutate({ id: care.id, value: "helpful" })}
        >
          {t(I18nKey.MICHO$OPEN_CHAT)}
        </NavigationLink>
        <button
          type="button"
          disabled={feedback.isPending}
          onClick={() => feedback.mutate({ id: care.id, value: "not_now" })}
        >
          {t(I18nKey.MEMORY$MICHO_FEEDBACK_NOT_NOW)}
        </button>
        <button
          type="button"
          disabled={feedback.isPending}
          onClick={() => feedback.mutate({ id: care.id, value: "dismissed" })}
        >
          {t(I18nKey.BUTTON$CLOSE)}
        </button>
      </div>
      {feedback.isError && (
        <p role="alert" className="mt-2 text-xs text-status-error">
          {t(I18nKey.ERROR$GENERIC)}
        </p>
      )}
    </aside>
  );
}
