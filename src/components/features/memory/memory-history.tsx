import type { SearchHit } from "@openhands/agent-memory";

export function MemoryHistory({
  emptyText,
  hits = [],
}: {
  emptyText: string;
  hits?: SearchHit[];
}) {
  const sessions = [
    ...hits.reduce((groups, hit) => {
      const key = `${hit.ref.sourceId}:${hit.ref.sessionId}`;
      const session = groups.get(key) ?? {
        title: hit.title,
        agent: hit.agentIdentity.name,
        sourceId: hit.ref.sourceId,
        sessionId: hit.ref.sessionId,
        messages: [],
      };
      session.messages.push(hit);
      groups.set(key, session);
      return groups;
    }, new Map<string, { title: string; agent: string; sourceId: string; sessionId: string; messages: SearchHit[] }>()),
  ].map(([, session]) => session);

  return (
    <div data-testid="memory-history" className="space-y-3">
      {sessions.length === 0 ? (
        <p className="text-sm text-acp-settings-muted">{emptyText}</p>
      ) : (
        sessions.map((session) => (
          <article
            key={`${session.sourceId}:${session.sessionId}`}
            className="rounded-lg border border-border-input p-4"
          >
            <header className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div>
                <h2 className="font-medium">{session.title}</h2>
                <p className="text-xs text-acp-settings-muted">
                  {session.agent} · {session.sessionId}
                </p>
              </div>
            </header>
            <div className="space-y-3">
              {session.messages.map((hit) => (
                <div
                  key={`${hit.ref.messageId}:${hit.ref.revision}`}
                  className="border-t border-border-input pt-3 first:border-t-0 first:pt-0"
                >
                  <time
                    className="text-xs text-acp-settings-muted"
                    dateTime={hit.sourceTime ?? hit.capturedAt}
                  >
                    {hit.sourceTime ?? hit.capturedAt}
                  </time>
                  <p className="mt-1 whitespace-pre-wrap text-sm">{hit.text}</p>
                </div>
              ))}
            </div>
          </article>
        ))
      )}
    </div>
  );
}
