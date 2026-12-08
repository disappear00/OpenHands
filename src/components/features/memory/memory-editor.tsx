export function MemoryEditor({ emptyText }: { emptyText: string }) {
  return (
    <div
      data-testid="memory-editor"
      className="text-sm text-acp-settings-muted"
    >
      {emptyText}
    </div>
  );
}
