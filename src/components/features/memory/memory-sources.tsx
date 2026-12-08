import type { SourceView } from "@openhands/agent-memory";

export function MemorySources({
  sources = [],
  emptyText,
}: {
  sources?: SourceView[];
  emptyText: string;
}) {
  return (
    <div data-testid="memory-sources">
      {sources.length === 0 ? (
        <p className="text-sm text-acp-settings-muted">{emptyText}</p>
      ) : (
        sources.map((source) => (
          <div key={source.config.id}>
            {source.config.id} — {source.status.state}
          </div>
        ))
      )}
    </div>
  );
}
