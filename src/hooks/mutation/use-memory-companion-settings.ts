import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_MICHO_CLOSENESS_ANCHORS,
  type CompanionSettings,
} from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import {
  MEMORY_QUERY_KEYS,
  SETTINGS_QUERY_KEYS,
} from "#/hooks/query/query-keys";
import SettingsService from "#/api/settings-service/settings-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { ensureMichoIdentity } from "#/api/memory-service/micho-identity.api";

export function useUpdateMemoryCompanionSettings() {
  const queryClient = useQueryClient();
  const { backend } = useActiveBackend();
  return useMutation({
    mutationFn: async (settings: CompanionSettings) => {
      if (
        backend.kind !== "local" ||
        getActiveBackend().backend.id !== backend.id
      )
        throw new Error("Micho requires its local backend.");
      if (settings.analysisEnabled) {
        // Reuse the platform's existing persistent memory flag. Never turn it
        // off with Micho: other profiles may also depend on this shared setting.
        await SettingsService.saveSettings({
          agent_settings_diff: { agent_context: { load_memory: true } },
        });
        if (getActiveBackend().backend.id !== backend.id)
          throw new Error("Micho backend changed.");
        await ensureMichoIdentity();
      }
      return getMemoryServiceClient().setCompanionSettings({
        analysisEnabled: settings.analysisEnabled,
        proactiveContactEnabled: settings.proactiveContactEnabled,
        timeZone: settings.timeZone ?? "UTC",
        closenessAnchors:
          settings.closenessAnchors ??
          DEFAULT_MICHO_CLOSENESS_ANCHORS.map((anchor) => ({ ...anchor })),
      });
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(
        MEMORY_QUERY_KEYS.companionSettings(MEMORY_INSTANCE_ID),
        settings,
      );
      void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEYS.all });
    },
    meta: { disableToast: true },
  });
}
