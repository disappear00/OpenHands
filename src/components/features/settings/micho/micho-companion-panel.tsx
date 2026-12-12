import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";
import {
  useMemoryCareIntents,
  useMemoryCompanionSettings,
  useMemoryEmotionObservations,
} from "#/hooks/query/use-memory-companion";
import { useUpdateMemoryCompanionSettings } from "#/hooks/mutation/use-memory-companion-settings";
import { useMemoryCareFeedback } from "#/hooks/mutation/use-memory-care-feedback";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { useEnsureMichoProfile } from "#/hooks/mutation/use-ensure-micho-profile";
import { MICHO_AVATAR_PATH } from "#/constants/micho";
import { MichoRulesForm } from "./micho-rules-form";
import { MichoPersonaSettings } from "./micho-persona-settings";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useOpenMicho } from "#/hooks/mutation/use-open-micho";
import { useNavigation } from "#/context/navigation-context";

function Toggle({
  checked,
  disabled,
  id,
  label,
  description,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  id: string;
  label: string;
  description: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border-input p-3">
      <input
        id={id}
        aria-labelledby={`${id}-label`}
        type="checkbox"
        className="mt-1 size-4 accent-accent"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="flex flex-col gap-1">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="cursor-pointer text-sm font-medium text-foreground"
        >
          {label}
        </label>
        <span className="text-xs text-acp-settings-muted">{description}</span>
      </span>
    </div>
  );
}

export function MichoCompanionPanel() {
  const { t } = useTranslation("openhands");
  const settings = useMemoryCompanionSettings();
  const observations = useMemoryEmotionObservations();
  const intents = useMemoryCareIntents();
  const update = useUpdateMemoryCompanionSettings();
  const feedback = useMemoryCareFeedback();
  const { backend } = useActiveBackend();
  const profile = useMichoProfile({ enabled: backend.kind === "local" });
  const ensureProfile = useEnsureMichoProfile();
  const open = useOpenMicho();
  const { navigate } = useNavigation();
  const value = settings.data;

  const change = (
    field:
      | "analysisEnabled"
      | "proactiveContactEnabled"
      | "modelAnalysisEnabled"
      | "inlineCompanionEnabled",
    checked: boolean,
  ) => {
    if (!value) return;
    update.mutate({ ...value, [field]: checked });
  };

  return (
    <section
      aria-labelledby="micho-companion-title"
      className="rounded-lg border border-border-input p-4"
    >
      <div className="flex flex-wrap items-start gap-4">
        <img
          src={MICHO_AVATAR_PATH}
          alt={t(I18nKey.MEMORY$MICHO_AVATAR_ALT)}
          className="size-16 shrink-0 rounded-full object-cover"
        />
        <div className="min-w-0 flex-1">
          <h2 id="micho-companion-title" className="text-base font-semibold">
            {t(I18nKey.MEMORY$MICHO_TITLE)}
          </h2>
          <p className="mt-1 text-sm text-acp-settings-muted">
            {t(I18nKey.MEMORY$MICHO_DESCRIPTION)}
          </p>
        </div>
      </div>
      {settings.isError ? (
        <p role="status" className="mt-4 text-sm text-status-error">
          {t(I18nKey.MEMORY$UNAVAILABLE)}
        </p>
      ) : value ? (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <Toggle
            id="micho-analysis-toggle"
            checked={value.analysisEnabled}
            disabled={update.isPending}
            label={t(I18nKey.MEMORY$MICHO_ANALYSIS)}
            description={t(I18nKey.MEMORY$MICHO_ANALYSIS_DESCRIPTION)}
            onChange={(checked) => change("analysisEnabled", checked)}
          />
          <Toggle
            id="micho-proactive-toggle"
            checked={value.proactiveContactEnabled}
            disabled={update.isPending || !value.analysisEnabled}
            label={t(I18nKey.MEMORY$MICHO_PROACTIVE)}
            description={t(I18nKey.MEMORY$MICHO_PROACTIVE_DESCRIPTION)}
            onChange={(checked) => change("proactiveContactEnabled", checked)}
          />
          <Toggle
            id="micho-model-toggle"
            checked={value.modelAnalysisEnabled ?? false}
            disabled={
              update.isPending ||
              !value.analysisEnabled ||
              backend.kind !== "local"
            }
            label={t(I18nKey.MICHO$MODEL_ANALYSIS)}
            description={t(I18nKey.MICHO$MODEL_ANALYSIS_DESCRIPTION)}
            onChange={(checked) => change("modelAnalysisEnabled", checked)}
          />
          <Toggle
            id="micho-inline-toggle"
            checked={value.inlineCompanionEnabled ?? false}
            disabled={
              update.isPending ||
              !value.analysisEnabled ||
              !value.modelAnalysisEnabled ||
              !value.proactiveContactEnabled ||
              backend.kind !== "local"
            }
            label={t(I18nKey.MICHO$INLINE_COMPANION)}
            description={t(I18nKey.MICHO$INLINE_COMPANION_DESCRIPTION)}
            onChange={(checked) => change("inlineCompanionEnabled", checked)}
          />
        </div>
      ) : null}
      {!settings.isLoading && !settings.isError && !value && (
        <p role="status" className="mt-4 text-sm text-status-error">
          {t(I18nKey.MEMORY$UNAVAILABLE)}
        </p>
      )}
      <p className="mt-4 text-xs text-acp-settings-muted">
        {t(I18nKey.MEMORY$MICHO_PRIVACY)}
      </p>
      {(profile.data?.id || backend.kind !== "local") && (
        <MichoPersonaSettings
          key={backend.id}
          profileId={profile.data?.id ?? undefined}
        />
      )}
      {value && (
        <MichoRulesForm
          settings={value}
          isSaving={update.isPending}
          onSave={update.mutateAsync}
        />
      )}
      {update.isError && (
        <p role="alert" className="mt-3 text-sm text-status-error">
          {t(I18nKey.ERROR$GENERIC)}
        </p>
      )}
      <p className="mt-4 text-xs leading-5 text-acp-settings-muted">
        {t(I18nKey.MICHO$PLANNED_CAPABILITIES)}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
          disabled={
            !value ||
            !value.analysisEnabled ||
            open.isPending ||
            backend.kind !== "local"
          }
          onClick={async () => {
            try {
              const id = await open.mutateAsync();
              navigate(`/conversations/${id}`);
            } catch {
              /* Keep settings open with a retryable error; never replace a missing history silently. */
            }
          }}
        >
          {t(I18nKey.MICHO$OPEN_CHAT)}
        </button>
        {profile.data ? (
          <span className="text-xs text-acp-settings-muted">
            {t(I18nKey.MEMORY$MICHO_PROFILE_READY)}
          </span>
        ) : (
          <button
            type="button"
            className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
            disabled={ensureProfile.isPending || backend.kind !== "local"}
            onClick={() => ensureProfile.mutate()}
          >
            {t(I18nKey.MEMORY$MICHO_PROFILE_SETUP)}
          </button>
        )}
        <span className="text-xs text-acp-settings-muted">
          {t(I18nKey.MEMORY$MICHO_PROFILE_SETUP_DESCRIPTION)}
        </span>
      </div>
      {open.isError && (
        <p role="alert" className="mt-3 text-sm text-status-error">
          {t(I18nKey.ERROR$GENERIC)}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-acp-settings-muted">
        <span>
          {t(I18nKey.MEMORY$MICHO_OBSERVATIONS)}:{" "}
          {observations.data?.length ?? 0}
        </span>
        <span>
          {t(I18nKey.MEMORY$MICHO_PENDING)}: {intents.data?.length ?? 0}
        </span>
      </div>
      {intents.data?.length ? (
        <div className="mt-3 space-y-2">
          {intents.data.slice(0, 3).map((intent) => (
            <div
              key={intent.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-border-input p-2"
            >
              <span className="mr-auto text-xs text-acp-settings-muted">
                {t(I18nKey.MEMORY$MICHO_PENDING)}
              </span>
              <button
                type="button"
                className="rounded border border-border-input px-2 py-1 text-xs hover:bg-tertiary"
                disabled={feedback.isPending}
                onClick={() =>
                  feedback.mutate({
                    intentId: intent.id,
                    feedback: "not_now",
                    expectedStatus: intent.status,
                  })
                }
              >
                {t(I18nKey.MEMORY$MICHO_FEEDBACK_NOT_NOW)}
              </button>
              <button
                type="button"
                className="rounded border border-border-input px-2 py-1 text-xs hover:bg-tertiary"
                disabled={feedback.isPending}
                onClick={() =>
                  feedback.mutate({
                    intentId: intent.id,
                    feedback: "incorrect",
                    expectedStatus: intent.status,
                  })
                }
              >
                {t(I18nKey.MEMORY$MICHO_FEEDBACK_INCORRECT)}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
