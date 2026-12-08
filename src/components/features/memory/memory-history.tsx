export function MemoryHistory({ emptyText }: { emptyText: string }) {
  return (
    <div
      data-testid="memory-history"
      className="text-sm text-acp-settings-muted"
    >
      {emptyText}
    </div>
  );
}
