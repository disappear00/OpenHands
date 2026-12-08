export function MemoryCandidates({ emptyText }: { emptyText: string }) {
  return (
    <div
      data-testid="memory-candidates"
      className="text-sm text-acp-settings-muted"
    >
      {emptyText}
    </div>
  );
}
