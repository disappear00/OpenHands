import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MICHO_RELATIONSHIP_DIMENSIONS } from "@openhands/agent-memory";
import { useMichoPersonality } from "#/hooks/query/use-micho-personality";
import { I18nKey } from "#/i18n/declaration";
import { MichoClosenessEditor } from "./micho-closeness-editor";

const LABELS = {
  familiarity: I18nKey.MICHO$FAMILIARITY,
  communicationQuality: I18nKey.MICHO$COMMUNICATION_QUALITY,
  trust: I18nKey.MICHO$TRUST,
  personaFit: I18nKey.MICHO$PERSONA_FIT,
  proactiveReceptivity: I18nKey.MICHO$PROACTIVE_RECEPTIVITY,
  continuity: I18nKey.MICHO$CONTINUITY,
};
const CLOCK_REFRESH_MS = 5000;

export function MichoPersonalityPanel({
  timeZone,
  careEnabled,
}: {
  timeZone: string;
  careEnabled: boolean;
}) {
  const { t } = useTranslation("openhands");
  const view = useMichoPersonality();
  const state = view.data?.state;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!careEnabled) return undefined;
    const timer = window.setInterval(
      () => setNow(Date.now()),
      CLOCK_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [careEnabled]);
  const format = (value: string) =>
    new Intl.DateTimeFormat(undefined, {
      timeZone,
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(value));
  return (
    <section
      className="mt-6 space-y-3 border-t border-border-input pt-4"
      aria-labelledby="micho-personality-title"
    >
      <h3 id="micho-personality-title" className="text-sm font-semibold">
        {t(I18nKey.MICHO$RELATIONSHIP)}
      </h3>
      <p className="text-xs leading-5 text-acp-settings-muted">
        {t(I18nKey.MICHO$RELATIONSHIP_DESCRIPTION)}
      </p>
      {view.isError ? (
        <p role="status">{t(I18nKey.MEMORY$UNAVAILABLE)}</p>
      ) : state ? (
        <>
          <label className="flex items-center gap-3 text-sm">
            <span>{t(I18nKey.MICHO$CLOSENESS)}</span>
            <progress
              aria-label={t(I18nKey.MICHO$CLOSENESS)}
              value={state.closeness}
              max={100}
            />
            <output>
              {new Intl.NumberFormat(undefined, {
                style: "percent",
                maximumFractionDigits: 1,
              }).format(state.closeness / 100)}
            </output>
          </label>
          {view.data?.binding && (
            <MichoClosenessEditor
              key={`${view.data.binding.backendId}:${view.data.binding.profileId}:${view.data.binding.conversationId}`}
              binding={view.data.binding}
              state={state}
            />
          )}
          <dl className="grid grid-cols-2 gap-2 text-xs md:grid-cols-3">
            {MICHO_RELATIONSHIP_DIMENSIONS.map((key) => (
              <div key={key}>
                <dt className="text-acp-settings-muted">{t(LABELS[key])}</dt>
                <dd>{state.dimensions[key].toFixed(1)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-acp-settings-muted">
            {t(I18nKey.MICHO$NEXT_OPPORTUNITY)}:{" "}
            {!careEnabled
              ? t(I18nKey.MICHO$CARE_DISABLED)
              : state.nextEligibleAt && Date.parse(state.nextEligibleAt) > now
                ? format(state.nextEligibleAt)
                : t(I18nKey.MICHO$NO_COOLDOWN)}
          </p>
          <h4 className="text-sm font-semibold">{t(I18nKey.MICHO$TIMELINE)}</h4>
          <ol className="max-h-60 space-y-2 overflow-auto text-xs">
            {view.data?.timeline.map((event) => (
              <li
                key={event.id}
                className="rounded-md border border-border-input p-2"
              >
                <time dateTime={event.createdAt}>
                  {format(event.createdAt)}
                </time>
                <p>{event.reason}</p>
                {event.kind === "relationship" && (
                  <p>
                    {t(I18nKey.MICHO$CLOSENESS)}:{" "}
                    {event.closenessChange > 0 ? "+" : ""}
                    {event.closenessChange.toFixed(2)}
                  </p>
                )}
                {event.kind === "care" &&
                  event.status === "generated" &&
                  event.response && (
                    <p className="whitespace-pre-wrap">{event.response}</p>
                  )}
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}
