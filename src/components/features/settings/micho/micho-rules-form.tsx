import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_EMOTION_KEYWORDS,
  type CompanionSettings,
  type EmotionKeywordRules,
} from "@openhands/agent-memory";
import { I18nKey } from "#/i18n/declaration";
import { randomUUID } from "#/utils/random-uuid";

const KEYWORD_FIELDS = [
  { key: "distress", label: I18nKey.MICHO$DISTRESS_KEYWORDS },
  { key: "positive", label: I18nKey.MICHO$POSITIVE_KEYWORDS },
  { key: "highIntensity", label: I18nKey.MICHO$HIGH_KEYWORDS },
] as const;
const NUMBER_FIELDS = [
  {
    key: "cooldownMinutes",
    label: I18nKey.MICHO$COOLDOWN_MINUTES,
    min: 0,
    max: 10080,
  },
  { key: "dailyLimit", label: I18nKey.MICHO$DAILY_LIMIT, min: 0, max: 100 },
  {
    key: "lifetimeHours",
    label: I18nKey.MICHO$OBSERVATION_TTL_HOURS,
    min: 1,
    max: 720,
  },
] as const;
const INPUT_CLASS =
  "w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-focus";

function draftFromSettings(settings: CompanionSettings) {
  const rules = settings.keywordRules ?? DEFAULT_EMOTION_KEYWORDS;
  return {
    distress: rules.distress.join("\n"),
    positive: rules.positive.join("\n"),
    highIntensity: rules.highIntensity.join("\n"),
    cooldownMinutes: String(settings.cooldownMs / 60000),
    dailyLimit: String(settings.dailyLimit),
    lifetimeHours: String(settings.observationTtlMs / 3600000),
    quietEnabled: settings.quietHours !== null,
    quietStart: settings.quietHours?.start.padStart(5, "0") ?? "22:00",
    quietEnd: settings.quietHours?.end.padStart(5, "0") ?? "08:00",
    timeZone: settings.timeZone ?? "UTC",
    importantDates: (settings.importantDates ?? [])
      .map((entry) => `${entry.monthDay} ${entry.label}`)
      .join("\n"),
  };
}

function parseKeywords(value: string) {
  const seen = new Set<string>();
  return value
    .split(/\r?\n/)
    .map((term) => term.trim())
    .filter((term) => {
      const key = term.toLowerCase();
      if (!term || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Unsaved form drafts are local; the memory service remains the settings owner. */
export function MichoRulesForm({
  settings,
  isSaving,
  onSave,
}: {
  settings: CompanionSettings;
  isSaving: boolean;
  onSave: (settings: CompanionSettings) => Promise<CompanionSettings>;
}) {
  const { t } = useTranslation("openhands");
  const [draft, setDraft] = useState(() => draftFromSettings(settings));
  const [notice, setNotice] = useState<"invalid" | "saved" | null>(null);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(draftFromSettings(settings));
  const change = <K extends keyof typeof draft>(
    field: K,
    value: (typeof draft)[K],
  ) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setNotice(null);
  };

  const save = async () => {
    if (isSaving) return;
    const keywordRules: EmotionKeywordRules = {
      distress: parseKeywords(draft.distress),
      positive: parseKeywords(draft.positive),
      highIntensity: parseKeywords(draft.highIntensity),
    };
    let importantDates: NonNullable<CompanionSettings["importantDates"]>;
    try {
      new Intl.DateTimeFormat("en", { timeZone: draft.timeZone });
      importantDates = draft.importantDates
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = /^(\d{2}-\d{2})\s+(.+)$/.exec(line);
          if (
            !match ||
            match[2].length > 128 ||
            !Number.isFinite(Date.parse(`2000-${match[1]}T00:00:00Z`)) ||
            new Date(`2000-${match[1]}T00:00:00Z`)
              .toISOString()
              .slice(5, 10) !== match[1]
          )
            throw new Error("Invalid important date.");
          const previous = settings.importantDates?.find(
            (entry) => entry.monthDay === match[1] && entry.label === match[2],
          );
          return {
            id: previous?.id ?? randomUUID(),
            monthDay: match[1],
            label: match[2],
          };
        });
      if (importantDates.length > 50)
        throw new Error("Too many important dates.");
    } catch {
      setNotice("invalid");
      return;
    }
    if (
      Object.values(keywordRules).some(
        (terms) =>
          terms.length > 100 || terms.some((term) => [...term].length > 64),
      ) ||
      NUMBER_FIELDS.some(
        ({ key, min, max }) =>
          !draft[key].trim() ||
          !Number.isFinite(Number(draft[key])) ||
          Number(draft[key]) < min ||
          Number(draft[key]) > max,
      ) ||
      !Number.isInteger(Number(draft.dailyLimit))
    ) {
      setNotice("invalid");
      return;
    }
    setNotice(null);
    try {
      // Read the latest permissions rather than the form's initial snapshot.
      const saved = await onSave({
        ...settings,
        timeZone: draft.timeZone,
        importantDates,
        keywordRules,
        cooldownMs: Number(draft.cooldownMinutes) * 60000,
        dailyLimit: Number(draft.dailyLimit),
        observationTtlMs: Number(draft.lifetimeHours) * 3600000,
        quietHours: draft.quietEnabled
          ? { start: draft.quietStart, end: draft.quietEnd }
          : null,
      });
      setDraft(draftFromSettings(saved));
      setNotice("saved");
    } catch {
      // The shared mutation shows the error; keep all edits available for retry.
    }
  };

  return (
    <form
      className="mt-6 space-y-4 border-t border-border-input pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="text-sm font-semibold">{t(I18nKey.MICHO$RULES_TITLE)}</h3>
      <p className="text-xs leading-5 text-acp-settings-muted">
        {t(I18nKey.MICHO$RULES_DESCRIPTION)}
      </p>
      <fieldset disabled={isSaving} className="space-y-4">
        <label className="flex flex-col gap-2 text-sm">
          <span>{t(I18nKey.AUTOMATIONS$TIMEZONE)}</span>
          <input
            required
            className={INPUT_CLASS}
            value={draft.timeZone}
            onChange={(event) => change("timeZone", event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-2 text-sm">
          <span>{t(I18nKey.MICHO$IMPORTANT_DATES)}</span>
          <textarea
            rows={3}
            className={INPUT_CLASS}
            value={draft.importantDates}
            onChange={(event) => change("importantDates", event.target.value)}
          />
        </label>
        <div className="grid gap-3 md:grid-cols-3">
          {KEYWORD_FIELDS.map(({ key, label }) => (
            <label key={key} className="flex min-w-0 flex-col gap-2 text-sm">
              <span>{t(label)}</span>
              <textarea
                className={INPUT_CLASS}
                rows={6}
                value={draft[key]}
                onChange={(event) => change(key, event.target.value)}
              />
            </label>
          ))}
        </div>
        <button
          type="button"
          className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
          onClick={() => {
            setDraft((current) => ({
              ...current,
              distress: DEFAULT_EMOTION_KEYWORDS.distress.join("\n"),
              positive: DEFAULT_EMOTION_KEYWORDS.positive.join("\n"),
              highIntensity: DEFAULT_EMOTION_KEYWORDS.highIntensity.join("\n"),
            }));
            setNotice(null);
          }}
        >
          {t(I18nKey.MICHO$RESET_KEYWORDS)}
        </button>
        <div className="grid gap-3 md:grid-cols-3">
          {NUMBER_FIELDS.map(({ key, label, min, max }) => (
            <label key={key} className="flex min-w-0 flex-col gap-2 text-sm">
              <span>{t(label)}</span>
              <input
                className={INPUT_CLASS}
                type="number"
                required
                min={min}
                max={max}
                step={1}
                value={draft[key]}
                onChange={(event) => change(key, event.target.value)}
              />
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={draft.quietEnabled}
            onChange={(event) => change("quietEnabled", event.target.checked)}
          />
          <span>{t(I18nKey.MICHO$QUIET_HOURS)}</span>
        </label>
        {draft.quietEnabled && (
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-2 text-sm">
              <span>{t(I18nKey.MICHO$QUIET_START)}</span>
              <input
                type="time"
                required
                className={INPUT_CLASS}
                value={draft.quietStart}
                onChange={(event) => change("quietStart", event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-2 text-sm">
              <span>{t(I18nKey.MICHO$QUIET_END)}</span>
              <input
                type="time"
                required
                className={INPUT_CLASS}
                value={draft.quietEnd}
                onChange={(event) => change("quietEnd", event.target.value)}
              />
            </label>
          </div>
        )}
        <p className="text-xs leading-5 text-acp-settings-muted">
          {t(I18nKey.MICHO$POLICY_DESCRIPTION)}
        </p>
        <button
          type="submit"
          disabled={!dirty || isSaving}
          className="rounded-md border border-border-input px-4 py-2 text-sm hover:bg-tertiary disabled:opacity-50"
        >
          {t(
            isSaving ? I18nKey.SETTINGS$SAVING : I18nKey.SETTINGS$SAVE_CHANGES,
          )}
        </button>
      </fieldset>
      {notice === "invalid" && (
        <p role="alert" className="text-sm text-status-error">
          {t(I18nKey.MICHO$RULES_INVALID)}
        </p>
      )}
      {notice === "saved" && (
        <p role="status" className="text-sm text-foreground">
          {t(I18nKey.SETTINGS$SAVED)}
        </p>
      )}
    </form>
  );
}
