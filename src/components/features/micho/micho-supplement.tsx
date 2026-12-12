import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { CompanionResponse, CareFeedback } from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";
import { I18nKey } from "#/i18n/declaration";
import { MICHO_AVATAR_PATH } from "#/constants/micho";
import { NavigationLink } from "#/components/shared/navigation-link";
import { useMemoryMichoSession } from "#/hooks/query/use-memory-companion";

export function MichoSupplement({ response }: { response: CompanionResponse }) {
  const { t } = useTranslation("openhands");
  const queryClient = useQueryClient();
  const binding = useMemoryMichoSession();
  const feedback = useMutation({
    mutationFn: (value: CareFeedback) =>
      getMemoryServiceClient().provideCompanionFeedback(response.id, value),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.root(MEMORY_INSTANCE_ID),
      }),
    meta: { disableToast: true },
  });
  return (
    <aside
      aria-label={t(I18nKey.MICHO$SUPPLEMENT)}
      className="my-2 rounded-lg border border-border-input bg-surface p-3"
    >
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <img
          src={MICHO_AVATAR_PATH}
          alt={t(I18nKey.MEMORY$MICHO_AVATAR_ALT)}
          className="size-7 rounded-full"
        />
        <span>{t(I18nKey.MICHO$SUPPLEMENT)}</span>
      </div>
      <p className="whitespace-pre-wrap wrap-anywhere text-sm text-foreground">
        {response.response}
      </p>
      <div className="mt-3 flex flex-wrap gap-3 text-xs">
        {binding.data && (
          <NavigationLink to={`/conversations/${binding.data.conversationId}`}>
            {t(I18nKey.MICHO$OPEN_CHAT)}
          </NavigationLink>
        )}
        <button
          type="button"
          disabled={feedback.isPending}
          onClick={() => feedback.mutate("not_now")}
        >
          {t(I18nKey.MEMORY$MICHO_FEEDBACK_NOT_NOW)}
        </button>
        <button
          type="button"
          disabled={feedback.isPending}
          onClick={() => feedback.mutate("incorrect")}
        >
          {t(I18nKey.MEMORY$MICHO_FEEDBACK_INCORRECT)}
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
