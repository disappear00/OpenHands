import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_MICHO_CLOSENESS_ANCHORS,
  MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH,
  type CompanionSettings,
} from "@openhands/agent-memory";
import { I18nKey } from "#/i18n/declaration";

/** Scores and schedules remain model-owned; users may edit the scoring descriptions. */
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
  const [timeZone, setTimeZone] = useState(settings.timeZone ?? "UTC");
  const [anchors, setAnchors] = useState(() =>
    (settings.closenessAnchors ?? DEFAULT_MICHO_CLOSENESS_ANCHORS).map(
      (anchor) => ({ ...anchor }),
    ),
  );
  const [notice, setNotice] = useState<
    "invalid" | "anchors-invalid" | "saved" | null
  >(null);
  return (
    <form
      className="mt-6 space-y-4 border-t border-border-input pt-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (isSaving) return;
        try {
          new Intl.DateTimeFormat("en", { timeZone });
        } catch {
          setNotice("invalid");
          return;
        }
        if (
          anchors.some(
            (anchor) =>
              !anchor.description.trim() ||
              [...anchor.description].length >
                MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH,
          )
        ) {
          setNotice("anchors-invalid");
          return;
        }
        try {
          const saved = await onSave({
            ...settings,
            timeZone,
            closenessAnchors: anchors,
          });
          setTimeZone(saved.timeZone ?? "UTC");
          setAnchors(
            (saved.closenessAnchors ?? DEFAULT_MICHO_CLOSENESS_ANCHORS).map(
              (anchor) => ({ ...anchor }),
            ),
          );
          setNotice("saved");
        } catch {
          /* Shared mutation reports failure; preserve the draft. */
        }
      }}
    >
      <label className="flex flex-col gap-2 text-sm">
        <span>{t(I18nKey.AUTOMATIONS$TIMEZONE)}</span>
        <input
          required
          disabled={isSaving}
          className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-focus"
          value={timeZone}
          onChange={(event) => {
            setTimeZone(event.target.value);
            setNotice(null);
          }}
        />
      </label>
      <fieldset disabled={isSaving} className="space-y-3">
        <legend className="text-sm font-semibold">
          {t(I18nKey.MICHO$CLOSENESS_ANCHORS)}
        </legend>
        <p className="text-xs leading-5 text-acp-settings-muted">
          {t(I18nKey.MICHO$CLOSENESS_ANCHORS_DESCRIPTION)}
        </p>
        {anchors.map((anchor) => (
          <label key={anchor.score} className="flex flex-col gap-2 text-sm">
            <span>
              {t(I18nKey.MICHO$CLOSENESS_ANCHOR)} {anchor.score}
            </span>
            <textarea
              rows={3}
              required
              maxLength={MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-focus"
              value={anchor.description}
              onChange={(event) => {
                setAnchors((current) =>
                  current.map((value) =>
                    value.score === anchor.score
                      ? { ...value, description: event.target.value }
                      : value,
                  ),
                );
                setNotice(null);
              }}
            />
          </label>
        ))}
        <button
          type="button"
          className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
          onClick={() => {
            setAnchors(
              DEFAULT_MICHO_CLOSENESS_ANCHORS.map((anchor) => ({ ...anchor })),
            );
            setNotice(null);
          }}
        >
          {t(I18nKey.MICHO$RESET_CLOSENESS_ANCHORS)}
        </button>
      </fieldset>
      <button
        type="submit"
        disabled={
          isSaving ||
          (timeZone === (settings.timeZone ?? "UTC") &&
            JSON.stringify(anchors) ===
              JSON.stringify(
                settings.closenessAnchors ?? DEFAULT_MICHO_CLOSENESS_ANCHORS,
              ))
        }
        className="rounded-md border border-border-input px-4 py-2 text-sm hover:bg-tertiary disabled:opacity-50"
      >
        {t(isSaving ? I18nKey.SETTINGS$SAVING : I18nKey.SETTINGS$SAVE_CHANGES)}
      </button>
      {notice === "invalid" && (
        <p role="alert" className="text-sm text-status-error">
          {t(I18nKey.MICHO$TIMEZONE_INVALID)}
        </p>
      )}
      {notice === "saved" && (
        <p role="status" className="text-sm text-foreground">
          {t(I18nKey.SETTINGS$SAVED)}
        </p>
      )}
      {notice === "anchors-invalid" && (
        <p role="alert" className="text-sm text-status-error">
          {t(I18nKey.MICHO$CLOSENESS_ANCHORS_INVALID)}
        </p>
      )}
    </form>
  );
}
