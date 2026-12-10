import React from "react";
import { setTelemetryCloudContext } from "#/services/telemetry";

/** Clear the removed hosted identity context for local Agent Server sessions. */
export const useTelemetryIdentity = () => {
  React.useEffect(() => {
    setTelemetryCloudContext(null);
  }, []);
};
