import {
  CheckCircle2,
  CircleAlert,
  Download,
  FileInput,
  LoaderCircle,
  Terminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { HttpError } from "@openhands/typescript-client";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  LocalAcpAgentStatus,
  ManagedAcpInstallResult,
} from "#/api/acp-service/acp-service.api";
import { BrandButton } from "#/components/features/settings/brand-button";
import AgentProfilesService, {
  type AgentProfileSaveInput,
} from "#/api/agent-profiles-service/agent-profiles-service.api";
import { I18nKey } from "#/i18n/declaration";
import {
  useInstallLocalAcpAgent,
  useLocalAcpAgents,
} from "#/hooks/query/use-local-acp-agents";
import { useAgentProfiles } from "#/hooks/query/use-agent-profiles";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import {
  displayErrorToast,
  displaySuccessToast,
} from "#/utils/custom-toast-handlers";
import { cn } from "#/utils/utils";
import { formatCommand } from "#/utils/acp-command";
import { getManagedAgentBridge, isDesktopShell } from "#/utils/desktop-shell";

export function LocalAcpAgentsPanel() {
  const { t } = useTranslation("openhands");
  const agents = useLocalAcpAgents();
  const profiles = useAgentProfiles();
  const { backend, orgId } = useActiveBackend();
  const install = useInstallLocalAcpAgent();
  const queryClient = useQueryClient();
  const acpProfileNames =
    profiles.data?.profiles
      .filter((profile) => profile.agent_kind === "acp")
      .map((profile) => profile.name) ?? [];
  const acpProfileDetails = useQueries({
    queries: acpProfileNames.map((name) => ({
      queryKey: AGENT_PROFILES_QUERY_KEYS.detail(backend.id, orgId, name),
      queryFn: () => AgentProfilesService.getProfile(name),
      staleTime: 30_000,
      retry: false,
    })),
  });

  const ensureProfile = async (
    agent: LocalAcpAgentStatus,
    managed: ManagedAcpInstallResult | null = null,
    importGlobal = false,
  ) => {
    const isGlobalHermes = importGlobal && agent.providerKey === "hermes";
    const profileServer =
      managed || isGlobalHermes ? "custom" : agent.profileServer;
    const profileCommand = formatCommand([
      managed?.command ??
        (isGlobalHermes
          ? "hermes"
          : (agent.profileCommand ?? agent.executable)),
    ]);
    const profileArgs =
      managed?.args ?? (isGlobalHermes ? ["acp"] : agent.profileArgs);
    try {
      const existing = await AgentProfilesService.getProfile(agent.providerKey);
      if (!managed && agent.profileServer !== "custom") return;
      if (
        existing.profile.agent_kind === "acp" &&
        existing.profile.acp_server === profileServer &&
        existing.profile.acp_command === profileCommand &&
        JSON.stringify(existing.profile.acp_args ?? []) ===
          JSON.stringify(profileArgs)
      )
        return;
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
    const profile: AgentProfileSaveInput = {
      agent_kind: "acp",
      acp_server: profileServer,
      acp_command: profileCommand,
      acp_args: profileArgs,
      acp_model: null,
      acp_effort: null,
      mcp_server_refs: null,
      secret_refs: null,
    };
    await AgentProfilesService.saveProfile(agent.providerKey, profile);
    await queryClient.invalidateQueries({
      queryKey: AGENT_PROFILES_QUERY_KEYS.all,
    });
  };

  const handleInstall = async (agent: LocalAcpAgentStatus) => {
    try {
      const managed = await install.mutateAsync(agent.providerKey);
      await ensureProfile(agent, managed);
      displaySuccessToast(
        t(I18nKey.SETTINGS$ACP_AGENT_INSTALLED, {
          name: agent.name,
        }),
      );
    } catch (error) {
      displayErrorToast(error instanceof Error ? error.message : null);
    }
  };

  const handleImport = async (
    agent: LocalAcpAgentStatus,
    existingProfile: {
      acp_server?: string;
      acp_command?: string | null;
      acp_args?: string[] | null;
    } | null,
  ) => {
    try {
      const managed = agent.command
        ? {
            providerKey: agent.providerKey,
            version: agent.version,
            command: agent.command,
            args: agent.args,
          }
        : existingProfile?.acp_server === "custom" &&
            existingProfile.acp_command
          ? {
              providerKey: agent.providerKey,
              version: null,
              command: existingProfile.acp_command,
              args: existingProfile.acp_args ?? [],
            }
          : null;
      await ensureProfile(agent, managed, !managed);
      displaySuccessToast(
        t(I18nKey.SETTINGS$ACP_AGENT_IMPORTED, { name: agent.name }),
      );
    } catch (error) {
      displayErrorToast(error instanceof Error ? error.message : null);
    }
  };

  const handleOpenTerminal = async (agent: LocalAcpAgentStatus) => {
    try {
      const bridge = getManagedAgentBridge();
      if (!bridge?.openManagedAgentTerminal) {
        throw new Error(
          "Desktop terminal bridge is unavailable; restart Micho.",
        );
      }
      await bridge.openManagedAgentTerminal(agent.providerKey);
    } catch (error) {
      displayErrorToast(error instanceof Error ? error.message : null);
    }
  };

  return (
    <section
      data-testid="local-acp-agents-panel"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4"
    >
      <div>
        <h2 className="text-base font-medium text-contrast">
          {t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_TITLE)}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_DESCRIPTION)}
        </p>
      </div>
      {agents.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          {t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_SCANNING)}
        </div>
      ) : agents.error ? (
        <div className="flex items-center gap-2 text-sm text-feedback-error">
          <CircleAlert className="size-4" aria-hidden />
          {t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_ERROR)}
        </div>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          {agents.data?.map((agent) => {
            const matchingProfile = acpProfileDetails.find(
              (query) =>
                query.data?.profile.agent_kind === "acp" &&
                query.data.profile.name === agent.providerKey &&
                (query.data.profile.acp_server === agent.profileServer ||
                  query.data.profile.acp_server === "custom"),
            )?.data?.profile;
            const acpProfile =
              matchingProfile?.agent_kind === "acp" ? matchingProfile : null;
            const configured = Boolean(acpProfile);
            const managed = agent.managed;
            // A managed runtime is available even when the profile list is
            // stale, renamed, or has not finished refreshing yet.
            const available = agent.managed || agent.installed || configured;
            const statusText = managed
              ? t(I18nKey.SETTINGS$ACP_AGENT_STATUS_MANAGED)
              : agent.installed
                ? t(I18nKey.SETTINGS$ACP_AGENT_STATUS_GLOBAL)
                : t(I18nKey.SETTINGS$ACP_AGENT_STATUS_NOT_INSTALLED);
            const isInstalling =
              install.isPending && install.variables === agent.providerKey;
            return (
              <div
                key={agent.providerKey}
                data-testid={`local-acp-agent-${agent.providerKey}`}
                className="flex flex-col items-start gap-3 rounded-md border border-border-input bg-canvas-base px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-contrast">{agent.name}</div>
                  <div
                    className={cn(
                      "flex items-center gap-1 text-xs break-words",
                      available ? "text-feedback-success" : "text-muted",
                    )}
                  >
                    {available ? (
                      <CheckCircle2 className="size-3.5" aria-hidden />
                    ) : null}
                    {configured
                      ? `${statusText} · ${t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_CONFIGURED)}`
                      : statusText}
                  </div>
                </div>
                <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
                  <BrandButton
                    type="button"
                    variant="secondary"
                    testId={`install-local-acp-agent-${agent.providerKey}`}
                    isDisabled={managed || agent.installed || install.isPending}
                    onClick={() => void handleInstall(agent)}
                  >
                    {isInstalling ? (
                      <LoaderCircle
                        className="size-4 animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <Download className="size-4" aria-hidden />
                    )}
                    {isInstalling
                      ? t(I18nKey.SETTINGS$ACP_AGENT_DISCOVERY_INSTALLING)
                      : statusText}
                  </BrandButton>
                  <BrandButton
                    type="button"
                    variant="secondary"
                    testId={`import-local-acp-agent-${agent.providerKey}`}
                    isDisabled={!available || install.isPending}
                    onClick={() => void handleImport(agent, acpProfile)}
                  >
                    <FileInput className="size-4" aria-hidden />
                    {configured
                      ? t(I18nKey.SETTINGS$ACP_AGENT_IMPORTED)
                      : t(I18nKey.SETTINGS$ACP_AGENT_IMPORT)}
                  </BrandButton>
                  {isDesktopShell() && managed ? (
                    <BrandButton
                      type="button"
                      variant="secondary"
                      testId={`open-terminal-local-acp-agent-${agent.providerKey}`}
                      isDisabled={!available}
                      onClick={() => void handleOpenTerminal(agent)}
                    >
                      <Terminal className="size-4" aria-hidden />
                      {t(I18nKey.SETTINGS$ACP_AGENT_OPEN_TERMINAL)}
                    </BrandButton>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
