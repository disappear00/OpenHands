import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  MichoSessionBinding,
  MichoPersonalityView,
} from "@openhands/agent-memory";
import { I18nKey } from "#/i18n/declaration";
import { useSetMichoCloseness } from "#/hooks/mutation/use-set-micho-closeness";

export function MichoClosenessEditor({
  binding,
  state,
}: {
  binding: MichoSessionBinding;
  state: MichoPersonalityView["state"];
}) {
  const { t } = useTranslation("openhands");
  const edit = useSetMichoCloseness();
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const valid =
    draft !== null &&
    draft.trim() !== "" &&
    Number.isFinite(Number(draft)) &&
    Number(draft) >= 0 &&
    Number(draft) <= 100;
  return (
    <div className="space-y-2">
      <p className="text-xs leading-5 text-acp-settings-muted">
        {t(I18nKey.MICHO$SET_CLOSENESS_DESCRIPTION)}
      </p>
      {draft === null ? (
        <button
          type="button"
          className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
          onClick={() => {
            setDraft(String(state.closeness));
            setSaved(false);
            edit.reset();
          }}
        >
          {t(I18nKey.MICHO$SET_CLOSENESS)}
        </button>
      ) : (
        <form
          aria-label={t(I18nKey.MICHO$SET_CLOSENESS)}
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!valid || edit.isPending) return;
            try {
              await edit.mutateAsync({
                binding,
                score: Number(draft),
                expectedRevision: state.revision,
              });
              setDraft(null);
              setSaved(true);
            } catch {
              /* Keep the user's draft for retry. */
            }
          }}
        >
          <label className="flex flex-col gap-2 text-sm">
            <span>{t(I18nKey.MICHO$CLOSENESS_VALUE)}</span>
            <input
              type="number"
              min={0}
              max={100}
              step="any"
              required
              disabled={edit.isPending}
              value={draft}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-focus"
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={!valid || edit.isPending}
              className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary disabled:opacity-50"
            >
              {t(
                edit.isPending
                  ? I18nKey.SETTINGS$SAVING
                  : I18nKey.SETTINGS$SAVE_CHANGES,
              )}
            </button>
            <button
              type="button"
              disabled={edit.isPending}
              className="rounded-md border border-border-input px-3 py-2 text-sm hover:bg-tertiary"
              onClick={() => {
                setDraft(null);
                edit.reset();
              }}
            >
              {t(I18nKey.BUTTON$CANCEL)}
            </button>
          </div>
          {edit.isError && (
            <p role="alert" className="text-sm text-status-error">
              {t(I18nKey.MICHO$CLOSENESS_SAVE_FAILED)}
            </p>
          )}
        </form>
      )}
      {saved && (
        <p role="status" className="text-sm text-foreground">
          {t(I18nKey.SETTINGS$SAVED)}
        </p>
      )}
    </div>
  );
}
