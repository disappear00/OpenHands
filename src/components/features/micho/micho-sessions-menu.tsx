import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { useMemoryMichoIdentity } from "#/hooks/query/use-memory-companion";
import { useMichoPersonality } from "#/hooks/query/use-micho-personality";
import { useOpenMicho } from "#/hooks/mutation/use-open-micho";
import { useDeleteConversation } from "#/hooks/mutation/use-delete-conversation";
import { useNavigation } from "#/context/navigation-context";
import { NavigationLink } from "#/components/shared/navigation-link";
import { ConfirmDeleteModal } from "#/components/features/conversation-panel/confirm-delete-modal";
import AgentServerConversationService from "#/api/conversation-service/agent-server-conversation-service.api";
import type { ConversationDeletionScope } from "#/api/conversation-service/agent-server-conversation-service.api";
import type { AppConversation } from "#/api/conversation-service/agent-server-conversation-service.types";
import { isMichoConversation } from "#/utils/micho-conversations";
import { uniqueById } from "#/utils/unique-by-id";
import { I18nKey } from "#/i18n/declaration";
import { MICHO_SETTINGS_PATH } from "#/constants/micho";
import { useBackendScopedPath } from "#/hooks/use-backend-scoped-path";
import { assertActiveEnvironment } from "#/utils/assert-active-environment";

const CLOSE_DELAY_MS = 200;
const PAGE_SIZE = 50;

export function MichoSessionsMenu() {
  const { t } = useTranslation("openhands");
  const { backend, orgId } = useActiveBackend();
  const backendScopedPath = useBackendScopedPath();
  const { navigate, currentPath, getCurrentPath, conversationId } =
    useNavigation();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<AppConversation | null>(null);
  const deleteScope = useRef<ConversationDeletionScope | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef(false);
  const profile = useMichoProfile({
    enabled: open && backend.kind === "local",
  });
  const identity = useMemoryMichoIdentity();
  const ownedIdentity =
    identity.data &&
    (identity.data.backendId === null || identity.data.backendId === backend.id)
      ? identity.data
      : null;
  const profileId = ownedIdentity?.profileId ?? profile.data?.id;
  const profileMissing = !!ownedIdentity && profile.isSuccess && !profile.data;
  const personality = useMichoPersonality();
  const create = useOpenMicho();
  const remove = useDeleteConversation();
  const query = useInfiniteQuery({
    queryKey: [
      "user",
      "conversations",
      "micho",
      backend.id,
      orgId,
      backend.connectionRevision ?? 0,
      profileId,
    ],
    queryFn: ({ pageParam }) =>
      AgentServerConversationService.searchConversations(PAGE_SIZE, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_page_id,
    enabled: open && backend.kind === "local" && !!profileId,
    retry: false,
    refetchInterval: open ? 30_000 : false,
  });
  const conversations = uniqueById(
    query.data?.pages.flatMap((page) => page.items) ?? [],
  ).filter((item) => isMichoConversation(item, profileId));
  const hasUnread = personality.data?.timeline.some(
    (event) =>
      event.kind === "care" &&
      event.status === "generated" &&
      !!event.response &&
      !event.feedback &&
      event.chat?.status !== "ready",
  );
  const cancelClose = () => {
    if (timer.current) clearTimeout(timer.current);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    setOpen(false);
    setDeleting(null);
    deleteScope.current = null;
  }, [backend.id, orgId, backend.connectionRevision]);
  return (
    <div
      ref={root}
      className="relative shrink-0"
      onMouseEnter={() => {
        hovered.current = true;
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={() => {
        hovered.current = false;
        cancelClose();
        timer.current = setTimeout(() => {
          if (!deleting && !root.current?.contains(document.activeElement))
            setOpen(false);
        }, CLOSE_DELAY_MS);
      }}
      onFocus={() => {
        cancelClose();
        setOpen(true);
      }}
      onBlur={(event) => {
        if (
          !hovered.current &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (deleting) setDeleting(null);
          trigger.current?.focus();
          setOpen(false);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t(I18nKey.MICHO$SESSIONS)}
        aria-expanded={open}
        aria-controls="micho-sessions-list"
        className="relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onClick={() => setOpen(true)}
      >
        <img
          src="/branding/micho-sidebar-banner.png"
          alt={t(I18nKey.MEMORY$MICHO_TITLE)}
          width={220}
          height={72}
          className="micho-sidebar-banner-offset max-w-none rounded-md object-contain"
        />
        {hasUnread && (
          <span
            aria-label={t(I18nKey.MICHO$CARE_CARD)}
            className="absolute right-2 top-2 size-2 rounded-full bg-accent"
          />
        )}
      </button>
      {open && (
        <section
          id="micho-sessions-list"
          aria-label={t(I18nKey.MICHO$SESSIONS)}
          className="absolute left-0 top-full z-50 mt-1 w-80 max-w-full rounded-lg border border-border-input bg-surface p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              {t(I18nKey.MICHO$SESSIONS)}
            </h2>
            <button
              type="button"
              disabled={create.isPending || profileMissing}
              className="rounded px-2 py-1 text-xs hover:bg-tertiary"
              onClick={async () => {
                const path = getCurrentPath?.() ?? currentPath;
                try {
                  const id = await create.mutateAsync();
                  if ((getCurrentPath?.() ?? currentPath) === path) {
                    setOpen(false);
                    navigate(`/conversations/${id}`);
                  }
                } catch {
                  /* Keep the menu and show a retryable error. */
                }
              }}
            >
              {t(I18nKey.MICHO$NEW_CHAT)}
            </button>
          </div>
          <ul className="max-h-80 space-y-1 overflow-y-auto">
            {conversations.map((item) => (
              <li
                key={item.id}
                className="flex items-center gap-2 rounded hover:bg-tertiary"
              >
                <NavigationLink
                  to={backendScopedPath(`/conversations/${item.id}`)}
                  onClick={() => setOpen(false)}
                  aria-current={conversationId === item.id ? "page" : undefined}
                  className="min-w-0 flex-1 truncate px-2 py-2 text-sm"
                >
                  {item.title || t(I18nKey.MICHO$NEW_CHAT)}
                </NavigationLink>
                <button
                  type="button"
                  aria-label={`${t(I18nKey.BUTTON$DELETE)} ${item.title || item.id}`}
                  className="rounded p-2 hover:bg-surface-raised"
                  onClick={() => {
                    try {
                      assertActiveEnvironment({ backend, orgId });
                      deleteScope.current =
                        AgentServerConversationService.createConversationDeletionScope();
                      setDeleting(item);
                    } catch {
                      setOpen(false);
                    }
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
          {(query.isLoading || profile.isLoading) && (
            <p role="status" className="text-xs">
              {t(I18nKey.HOME$LOADING)}
            </p>
          )}
          {!query.isLoading && !conversations.length && (
            <p className="py-2 text-xs text-acp-settings-muted">
              {t(I18nKey.MICHO$NO_SESSIONS)}
            </p>
          )}
          {query.hasNextPage && (
            <button
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => {
                trigger.current?.focus();
                void query.fetchNextPage();
              }}
              className="mt-2 rounded px-2 py-1 text-xs hover:bg-tertiary"
            >
              {t(I18nKey.MICHO$MORE_SESSIONS)}
            </button>
          )}
          {(query.isError ||
            profile.isError ||
            create.isError ||
            remove.isError) && (
            <p role="alert" className="text-xs text-status-error">
              {t(I18nKey.ERROR$GENERIC)}
            </p>
          )}
          {profileMissing && (
            <p role="status" className="mt-2 text-xs text-status-error">
              {t(I18nKey.MICHO$PROFILE_UNAVAILABLE)}
            </p>
          )}
          <NavigationLink
            to={MICHO_SETTINGS_PATH}
            onClick={() => setOpen(false)}
            className="mt-2 block text-xs"
          >
            {t(I18nKey.SETTINGS$TITLE)}
          </NavigationLink>
        </section>
      )}
      {deleting && (
        <ConfirmDeleteModal
          conversationTitle={deleting.title ?? undefined}
          isPending={remove.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const id = deleting.id;
            const scope = deleteScope.current;
            if (!scope) return;
            try {
              assertActiveEnvironment({ backend, orgId });
            } catch {
              setDeleting(null);
              return;
            }
            remove.mutate(
              { conversationId: id, deletionScope: scope },
              {
                onSuccess: () => {
                  setDeleting(null);
                  try {
                    assertActiveEnvironment({ backend, orgId });
                  } catch {
                    return;
                  }
                  if (conversationId === id) navigate(MICHO_SETTINGS_PATH);
                },
              },
            );
          }}
        />
      )}
    </div>
  );
}
