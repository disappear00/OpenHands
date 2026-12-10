import React from "react";
import { setTelemetryConsent } from "#/services/telemetry";
import { useSettings } from "./query/use-settings";

/** Keep local Agent Server telemetry consent aligned with its saved setting. */
export const useSyncTelemetryConsent = () => {
  const { data: settings } = useSettings();

  React.useEffect(() => {
    if (settings?.user_consents_to_analytics == null) return;

    const consent =
      settings.user_consents_to_analytics === true ? "granted" : "denied";
    void setTelemetryConsent(consent);
  }, [settings]);
};
