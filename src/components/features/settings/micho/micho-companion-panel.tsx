import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";
import { useMemoryCompanionSettings } from "#/hooks/query/use-memory-companion";
import { useUpdateMemoryCompanionSettings } from "#/hooks/mutation/use-memory-companion-settings";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { useEnsureMichoProfile } from "#/hooks/mutation/use-ensure-micho-profile";
import { MICHO_AVATAR_PATH } from "#/constants/micho";
import { MichoRulesForm } from "./micho-rules-form";
import { MichoPersonaSettings } from "./micho-persona-settings";
import { MichoPersonalityPanel } from "./micho-personality-panel";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useOpenMicho } from "#/hooks/mutation/use-open-micho";
import { useNavigation } from "#/context/navigation-context";

const TOGGLES = [
  {
    field: "analysisEnabled",
    label: I18nKey.MEMORY$MICHO_ANALYSIS,
    description: I18nKey.MICHO$DYNAMIC_ANALYSIS_DESCRIPTION,
  },
  {
    field: "proactiveContactEnabled",
    label: I18nKey.MEMORY$MICHO_PROACTIVE,
    description: I18nKey.MICHO$DYNAMIC_CARE_DESCRIPTION,
  },
  {
    field: "inlineCompanionEnabled",
    label: I18nKey.MICHO$INLINE_COMPANION,
    description: I18nKey.MICHO$INLINE_COMPANION_DESCRIPTION,
  },
] as const;

export function MichoCompanionPanel() {
  const { t } = useTranslation("openhands");
  const settings = useMemoryCompanionSettings();
  const update = useUpdateMemoryCompanionSettings();
  const { backend } = useActiveBackend();
  const profile = useMichoProfile({ enabled: backend.kind === "local" });
  const ensureProfile = useEnsureMichoProfile();
  const open = useOpenMicho();
  const { navigate } = useNavigation();
  const value = settings.data;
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
            {t(I18nKey.MICHO$PERSONALITY_DESCRIPTION)}
          </p>
        </div>
      </div>
      {settings.isError || (!settings.isLoading && !value) ? (
        <p role="status" className="mt-4 text-sm text-status-error">
          {t(I18nKey.MEMORY$UNAVAILABLE)}
        </p>
      ) : value ? (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {TOGGLES.map(({ field, label, description }) => (
            <label
              key={field}
              className="flex items-start gap-3 rounded-lg border border-border-input p-3"
            >
              <input
                type="checkbox"
                className="mt-1 size-4 accent-accent"
                aria-label={t(label)}
                checked={value[field] ?? false}
                disabled={
                  update.isPending ||
                  backend.kind !== "local" ||
                  (field !== "analysisEnabled" && !value.analysisEnabled)
                }
                onChange={(event) =>
                  update.mutate({ ...value, [field]: event.target.checked })
                }
              />
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">{t(label)}</span>
                <span className="text-xs text-acp-settings-muted">
                  {t(description)}
                </span>
              </span>
            </label>
          ))}
        </div>
      ) : null}
      <p className="mt-4 text-xs text-acp-settings-muted">
        {t(I18nKey.MICHO$PERSONALITY_PRIVACY)}
      </p>
      {(profile.data?.id || backend.kind !== "local") && (
        <MichoPersonaSettings
          key={backend.id}
          profileId={profile.data?.id ?? undefined}
        />
      )}
      {value && backend.kind === "local" && (
        <MichoRulesForm
          settings={value}
          isSaving={update.isPending}
          onSave={update.mutateAsync}
        />
      )}
      {value && backend.kind === "local" && (
        <MichoPersonalityPanel
          timeZone={value.timeZone ?? "UTC"}
          careEnabled={value.analysisEnabled && value.proactiveContactEnabled}
        />
      )}
      {update.isError && (
        <p role="alert" className="mt-3 text-sm text-status-error">
          {t(I18nKey.ERROR$GENERIC)}
        </p>
      )}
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
              navigate(`/conversations/${await open.mutateAsync()}`);
            } catch {
              /* Show retryable error, never replace history. */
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
      </div>
      {open.isError && (
        <p role="alert" className="mt-3 text-sm text-status-error">
          {t(I18nKey.ERROR$GENERIC)}
        </p>
      )}
    </section>
  );
}
