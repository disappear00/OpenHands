import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentProfile } from "#/api/agent-profiles-service/agent-profiles-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useMichoProfileDetail } from "#/hooks/query/use-micho-profile";
import {
  useSaveMichoPersona,
  type MichoPersonaDraft,
} from "#/hooks/mutation/use-save-micho-persona";
import { I18nKey } from "#/i18n/declaration";
import {
  MICHO_PERSONA,
  MICHO_SYSTEM_MESSAGE_SUFFIX,
} from "#/utils/micho-profile";

const INPUT_CLASS =
  "w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-focus";

function MichoPersonaForm({
  profile,
}: {
  profile: Extract<AgentProfile, { agent_kind: "openhands" }>;
}) {
  const { t } = useTranslation("openhands");
  const save = useSaveMichoPersona();
  const [draft, setDraft] = useState<MichoPersonaDraft | null>(null);
  const [notice, setNotice] = useState<"saved" | "failed" | null>(null);
  const value = draft ?? {
    persona: profile.persona ?? "",
    systemMessageSuffix: profile.system_message_suffix ?? "",
  };
  const dirty =
    value.persona !== (profile.persona ?? "") ||
    value.systemMessageSuffix !== (profile.system_message_suffix ?? "");
  const change = (patch: Partial<MichoPersonaDraft>) => {
    setDraft({ ...value, ...patch });
    setNotice(null);
  };

  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!dirty || !value.persona.trim() || save.isPending) return;
        setNotice(null);
        try {
          await save.mutateAsync({ profileId: profile.id, ...value });
          setDraft(null);
          setNotice("saved");
        } catch {
          setNotice("failed");
        }
      }}
    >
      <fieldset disabled={save.isPending} className="space-y-4">
        <label className="flex flex-col gap-2 text-sm">
          <span>{t(I18nKey.MICHO$PERSONA_PROMPT)}</span>
          <textarea
            rows={7}
            required
            className={INPUT_CLASS}
            value={value.persona}
            onChange={(event) => change({ persona: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span>{t(I18nKey.MICHO$PERSONA_SUFFIX)}</span>
          <textarea
            rows={3}
            className={INPUT_CLASS}
            value={value.systemMessageSuffix}
            onChange={(event) =>
              change({ systemMessageSuffix: event.target.value })
            }
          />
        </label>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
            onClick={() =>
              change({
                persona: MICHO_PERSONA,
                systemMessageSuffix: MICHO_SYSTEM_MESSAGE_SUFFIX,
              })
            }
          >
            {t(I18nKey.MICHO$RESET_PERSONA)}
          </button>
          <button
            type="submit"
            disabled={!dirty || !value.persona.trim() || save.isPending}
            className="rounded-md border border-border-input px-4 py-2 text-sm hover:bg-tertiary disabled:opacity-50"
          >
            {t(
              save.isPending
                ? I18nKey.SETTINGS$SAVING
                : I18nKey.MICHO$SAVE_PERSONA,
            )}
          </button>
        </div>
      </fieldset>
      {notice === "saved" && (
        <p role="status" className="text-sm text-foreground">
          {t(I18nKey.MICHO$PERSONA_SAVED)}
        </p>
      )}
      {notice === "failed" && (
        <p role="alert" className="text-sm text-status-error">
          {t(I18nKey.MICHO$PERSONA_SAVE_FAILED)}
        </p>
      )}
    </form>
  );
}

export function MichoPersonaSettings({ profileId }: { profileId?: string }) {
  const { t } = useTranslation("openhands");
  const { backend } = useActiveBackend();
  const detail = useMichoProfileDetail();
  const profile = detail.data?.profile;
  return (
    <section
      aria-labelledby="micho-persona-title"
      className="mt-6 space-y-4 border-t border-border-input pt-4"
    >
      <h3 id="micho-persona-title" className="text-sm font-semibold">
        {t(I18nKey.MICHO$PERSONA_TITLE)}
      </h3>
      <p className="text-xs leading-5 text-acp-settings-muted">
        {t(I18nKey.MICHO$PERSONA_DESCRIPTION)}
      </p>
      {backend.kind !== "local" ? (
        <p role="status" className="text-sm text-acp-settings-muted">
          {t(I18nKey.MICHO$PERSONA_LOCAL_ONLY)}
        </p>
      ) : profile ? (
        profile.agent_kind === "openhands" && profile.id === profileId ? (
          <MichoPersonaForm
            key={`${backend.id}:${backend.connectionRevision ?? 0}:${profile.id}`}
            profile={profile}
          />
        ) : (
          <p role="status" className="text-sm text-status-error">
            {t(I18nKey.MICHO$PERSONA_UNSUPPORTED)}
          </p>
        )
      ) : detail.isError ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-status-error">
            {t(I18nKey.MICHO$PERSONA_LOAD_FAILED)}
          </p>
          <button
            type="button"
            className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
            disabled={detail.isFetching}
            onClick={() => void detail.refetch()}
          >
            {t(I18nKey.MICHO$RETRY_PERSONA)}
          </button>
        </div>
      ) : (
        <p role="status" className="text-sm text-acp-settings-muted">
          {t(I18nKey.HOME$LOADING)}
        </p>
      )}
    </section>
  );
}
