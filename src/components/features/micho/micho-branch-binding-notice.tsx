import { useTranslation } from "react-i18next";
import type { AppConversation } from "#/api/conversation-service/agent-server-conversation-service.types";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useMemoryMichoSession } from "#/hooks/query/use-memory-companion";
import { useAdoptMichoBranch } from "#/hooks/mutation/use-adopt-micho-branch";
import { I18nKey } from "#/i18n/declaration";

export function MichoBranchBindingNotice({
  conversation,
  readOnly = false,
}: {
  conversation: AppConversation | null | undefined;
  readOnly?: boolean;
}) {
  const { t } = useTranslation("openhands");
  const { backend } = useActiveBackend();
  const current = useMemoryMichoSession();
  const adopt = useAdoptMichoBranch();
  const from = current.data;
  if (
    readOnly ||
    backend.kind !== "local" ||
    current.isError ||
    !from ||
    !conversation ||
    from.backendId !== backend.id ||
    from.conversationId === conversation.id ||
    conversation.id.startsWith("task-") ||
    conversation.launched_agent_profile?.agent_profile_id !== from.profileId
  )
    return null;
  return (
    <section
      className="space-y-2 rounded-md border border-border-input p-3"
      aria-label={t(I18nKey.MICHO$USE_BRANCH)}
    >
      <p className="text-sm">
        {t(I18nKey.MICHO$BRANCH_RELATIONSHIP_DESCRIPTION)}
      </p>
      <button
        type="button"
        disabled={adopt.isPending}
        className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary disabled:opacity-50"
        onClick={() => adopt.mutate({ from, conversationId: conversation.id })}
      >
        {t(
          adopt.isPending ? I18nKey.SETTINGS$SAVING : I18nKey.MICHO$USE_BRANCH,
        )}
      </button>
      {adopt.isError && (
        <p role="alert" className="text-sm text-status-error">
          {t(I18nKey.MICHO$BRANCH_MIGRATION_FAILED)}
        </p>
      )}
    </section>
  );
}
