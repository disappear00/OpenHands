import { useQuery } from "@tanstack/react-query";
import {
  getMemoryServiceClient,
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";
import {
  MemoryError,
  type CareIntent,
  type EmotionObservation,
} from "@openhands/agent-memory";

function memoryEnabled() {
  return (
    typeof sessionStorage !== "undefined" &&
    Boolean(sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY))
  );
}

export function useMemoryCompanionSettings() {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.companionSettings(MEMORY_INSTANCE_ID),
    queryFn: () => getMemoryServiceClient().getCompanionSettings(),
    enabled: memoryEnabled(),
    retry: false,
    // Hide projections while consent cannot be read, then recover boundedly.
    // An initial/refocus 429 must not leave proactive cards hidden forever.
    refetchInterval: (query) =>
      query.state.error instanceof MemoryError &&
      query.state.error.code === "UNAVAILABLE"
        ? 5_000
        : false,
    meta: { disableToast: true },
  });
}

export function useMemoryEmotionObservations(
  status: EmotionObservation["status"] = "active",
) {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.emotionObservations(MEMORY_INSTANCE_ID, status),
    queryFn: () => getMemoryServiceClient().listEmotionObservations(status),
    enabled: memoryEnabled(),
    retry: false,
    meta: { disableToast: true },
  });
}

export function useMemoryCareIntents(status: CareIntent["status"] = "queued") {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.careIntents(MEMORY_INSTANCE_ID, status),
    queryFn: () => getMemoryServiceClient().listCareIntents(status),
    enabled: memoryEnabled(),
    retry: false,
    refetchInterval: status === "dispatched" ? 5_000 : false,
    meta: { disableToast: true },
  });
}

export function useMemoryMichoSession() {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.michoSession(MEMORY_INSTANCE_ID),
    queryFn: () => getMemoryServiceClient().getMichoSession(),
    enabled: memoryEnabled(),
    retry: false,
    meta: { disableToast: true },
  });
}

export function memoryMichoIdentityQuery() {
  return {
    queryKey: MEMORY_QUERY_KEYS.michoIdentity(MEMORY_INSTANCE_ID),
    queryFn: () => getMemoryServiceClient().getMichoIdentity(),
    enabled: memoryEnabled(),
    retry: false,
    meta: { disableToast: true },
  };
}

export function useMemoryMichoIdentity() {
  return useQuery(memoryMichoIdentityQuery());
}
