import { useState } from "react";
import { useMemorySources } from "#/hooks/query/use-memory-sources";
import { useMemoryStatus } from "#/hooks/query/use-memory-status";
import i18n, { OPENHANDS_I18N_NAMESPACE } from "#/i18n";
import { I18nKey } from "#/i18n/declaration";
import { MemoryHistory } from "./memory-history";
import { MemorySources } from "./memory-sources";
import { useMemorySearch } from "#/hooks/query/use-memory-search";
import { bootstrapManagedMemorySession } from "#/api/memory-service/memory-service.api";

const TABS = ["history", "sources"] as const;
type MemoryTab = (typeof TABS)[number];
const TAB_KEYS = {
  history: I18nKey.MEMORY$TAB_HISTORY,
  sources: I18nKey.MEMORY$TAB_SOURCES,
} as const;

export function MemoryPage() {
  bootstrapManagedMemorySession(import.meta.env.VITE_MEMORY_ADMIN_TOKEN);
  const { t } = i18n;
  const [tab, setTab] = useState<MemoryTab>("history");
  const status = useMemoryStatus();
  const sources = useMemorySources();
  const [query, setQuery] = useState("");
  const search = useMemorySearch({ query, sort: "recent" });
  const unavailable = Boolean(status.error || sources.error);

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
      {unavailable && (
        <section role="status" className="rounded-lg border p-4">
          {t(I18nKey.MEMORY$UNAVAILABLE, { ns: OPENHANDS_I18N_NAMESPACE })}
        </section>
      )}
      <div
        role="tablist"
        aria-label={t(I18nKey.MEMORY$TITLE, { ns: OPENHANDS_I18N_NAMESPACE })}
        className="flex gap-2 border-b"
      >
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            className="border-b-2 px-3 py-2 text-sm capitalize"
            onClick={() => setTab(name)}
          >
            {t(TAB_KEYS[name], { ns: OPENHANDS_I18N_NAMESPACE })}
          </button>
        ))}
      </div>
      <section aria-label={`${tab} content`} className="min-h-0 flex-1">
        <input
          aria-label={t(I18nKey.MEMORY$TITLE, { ns: OPENHANDS_I18N_NAMESPACE })}
          className="w-full max-w-xl rounded-md border border-border-input bg-transparent px-3 py-2 text-sm text-contrast placeholder:text-text-dim focus:outline-none focus:ring-2 focus:ring-focus"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t(I18nKey.MEMORY$SELECT_FILTER, {
            ns: OPENHANDS_I18N_NAMESPACE,
          })}
        />
        {tab === "history" && (
          <MemoryHistory
            hits={search.data?.hits}
            emptyText={
              query
                ? t(I18nKey.MEMORY$NO_RESULTS, { ns: OPENHANDS_I18N_NAMESPACE })
                : t(I18nKey.MEMORY$NO_RESULTS, {
                    ns: OPENHANDS_I18N_NAMESPACE,
                  })
            }
          />
        )}
        {tab === "sources" && (
          <MemorySources
            sources={sources.data}
            emptyText={t(I18nKey.MEMORY$SELECT_FILTER, {
              ns: OPENHANDS_I18N_NAMESPACE,
            })}
          />
        )}
      </section>
    </main>
  );
}
