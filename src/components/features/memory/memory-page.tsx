import { useState } from "react";
import { useMemoryStatus } from "#/hooks/query/use-memory-status";
import i18n, { OPENHANDS_I18N_NAMESPACE } from "#/i18n";
import { I18nKey } from "#/i18n/declaration";
import { MemoryHistory } from "./memory-history";
import { useMemorySearch } from "#/hooks/query/use-memory-search";
import { useMemoryFilters } from "#/hooks/query/use-memory-filters";
import { bootstrapManagedMemorySession } from "#/api/memory-service/memory-service.api";
import { MichoCompanionPanel } from "./micho-companion-panel";

export function MemoryPage() {
  bootstrapManagedMemorySession(import.meta.env.VITE_MEMORY_ADMIN_TOKEN);
  const { t } = i18n;
  const status = useMemoryStatus();
  const filterOptions = useMemoryFilters();
  const [filters, setFilters] = useState({
    query: "",
    agentIdentityId: "",
    sessionId: "",
    projectId: "",
  });
  const search = useMemorySearch({
    query: filters.query,
    sort: "recent",
    ...(filters.agentIdentityId
      ? { agentIdentityId: filters.agentIdentityId }
      : {}),
    ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
    ...(filters.projectId ? { projectId: filters.projectId } : {}),
  });
  const unavailable = Boolean(status.error);
  const updateFilter = (name: keyof typeof filters, value: string) =>
    setFilters((current) => ({ ...current, [name]: value }));

  return (
    <main className="mx-auto flex h-full w-full max-w-6xl flex-col gap-6 overflow-auto p-6">
      <header>
        <h1 className="text-2xl font-semibold">
          {t(I18nKey.MEMORY$TITLE, { ns: OPENHANDS_I18N_NAMESPACE })}
        </h1>
        <p className="text-sm text-acp-settings-muted">
          {t(I18nKey.MEMORY$DESCRIPTION, { ns: OPENHANDS_I18N_NAMESPACE })}
        </p>
      </header>
      <MichoCompanionPanel />
      {unavailable && (
        <section role="status" className="rounded-lg border p-4">
          {t(I18nKey.MEMORY$UNAVAILABLE, { ns: OPENHANDS_I18N_NAMESPACE })}
        </section>
      )}
      <section className="min-h-0 flex-1">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span>
              {t(I18nKey.MEMORY$FILTER_MESSAGE, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
            </span>
            <input
              aria-label={t(I18nKey.MEMORY$FILTER_MESSAGE, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-contrast placeholder:text-text-dim focus:outline-none focus:ring-2 focus:ring-focus"
              value={filters.query}
              onChange={(event) => updateFilter("query", event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>
              {t(I18nKey.MEMORY$FILTER_AGENT, { ns: OPENHANDS_I18N_NAMESPACE })}
            </span>
            <select
              aria-label={t(I18nKey.MEMORY$FILTER_AGENT, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-contrast focus:outline-none focus:ring-2 focus:ring-focus"
              value={filters.agentIdentityId}
              onChange={(event) =>
                updateFilter("agentIdentityId", event.target.value)
              }
            >
              <option value="">
                {t(I18nKey.MEMORY$FILTER_ALL, { ns: OPENHANDS_I18N_NAMESPACE })}
              </option>
              {filterOptions.data?.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>
              {t(I18nKey.MEMORY$FILTER_SESSION, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
            </span>
            <select
              aria-label={t(I18nKey.MEMORY$FILTER_SESSION, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-contrast focus:outline-none focus:ring-2 focus:ring-focus"
              value={filters.sessionId}
              onChange={(event) =>
                updateFilter("sessionId", event.target.value)
              }
            >
              <option value="">
                {t(I18nKey.MEMORY$FILTER_ALL, { ns: OPENHANDS_I18N_NAMESPACE })}
              </option>
              {filterOptions.data?.sessions.map((session) => (
                <option
                  key={`${session.sourceId}:${session.id}`}
                  value={session.id}
                >
                  {session.title}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>
              {t(I18nKey.MEMORY$FILTER_PROJECT, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
            </span>
            <select
              aria-label={t(I18nKey.MEMORY$FILTER_PROJECT, {
                ns: OPENHANDS_I18N_NAMESPACE,
              })}
              className="w-full rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-contrast focus:outline-none focus:ring-2 focus:ring-focus"
              value={filters.projectId}
              onChange={(event) =>
                updateFilter("projectId", event.target.value)
              }
            >
              <option value="">
                {t(I18nKey.MEMORY$FILTER_ALL, { ns: OPENHANDS_I18N_NAMESPACE })}
              </option>
              {filterOptions.data?.projects.map((project) => (
                <option key={project} value={project}>
                  {project}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-4">
          <MemoryHistory
            hits={search.data?.hits}
            emptyText={t(I18nKey.MEMORY$NO_RESULTS, {
              ns: OPENHANDS_I18N_NAMESPACE,
            })}
          />
        </div>
      </section>
    </main>
  );
}
