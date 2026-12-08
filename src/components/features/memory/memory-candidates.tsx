import type { MemoryRecord } from "@openhands/agent-memory";

export function MemoryCandidates({
  emptyText,
  confirmLabel,
  candidates = [],
  onConfirm,
}: {
  emptyText: string;
  confirmLabel: string;
  candidates?: MemoryRecord[];
  onConfirm?: (candidate: MemoryRecord) => void;
}) {
  return (
    <div
      data-testid="memory-candidates"
      className="text-sm text-acp-settings-muted"
    >
      {candidates.length === 0
        ? emptyText
        : candidates.map((candidate) => (
            <article
              key={candidate.id}
              className="flex items-center justify-between gap-3 border-b py-3"
            >
              <span>{candidate.text}</span>
              <button type="button" onClick={() => onConfirm?.(candidate)}>
                {confirmLabel}
              </button>
            </article>
          ))}
    </div>
  );
}
