import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { useMemoryMichoIdentity } from "#/hooks/query/use-memory-companion";
import { useMichoPersonality } from "#/hooks/query/use-micho-personality";
import { useOpenMicho } from "#/hooks/mutation/use-open-micho";
import { useNavigation } from "#/context/navigation-context";
import { useCloseOnEscape } from "#/hooks/use-close-on-escape";
import type { ConversationGroupLaunch } from "#/components/features/conversation-panel/conversation-panel-list-helpers";
import { ConversationPanel } from "#/components/features/conversation-panel/conversation-panel";
import { NavigationLink } from "#/components/shared/navigation-link";
import { I18nKey } from "#/i18n/declaration";
import { MICHO_SETTINGS_PATH } from "#/constants/micho";

const CLOSE_DELAY_MS = 200;

export function MichoSessionsMenu() {
  const { t } = useTranslation("openhands");
  const { backend, orgId } = useActiveBackend();
  const { navigate, currentPath, getCurrentPath } = useNavigation();
  const create = useOpenMicho();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef(false);
  const interacting = useRef(false);
  const insideClick = useRef<MouseEvent | null>(null);
  const launchInFlight = useRef(false);
  const profile = useMichoProfile({
    enabled: open && backend.kind === "local",
  });
  const identity = useMemoryMichoIdentity();
  const ownedIdentity =
    identity.data &&
    (identity.data.backendId === null || identity.data.backendId === backend.id)
      ? identity.data
      : null;
  const profileId = ownedIdentity?.profileId ?? profile.data?.id ?? undefined;
  const profileMissing = !!ownedIdentity && profile.isSuccess && !profile.data;
  const launchDisabled =
    backend.kind !== "local" ||
    create.isPending ||
    identity.isLoading ||
    profileMissing ||
    profile.isLoading;
  const personality = useMichoPersonality();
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
  const close = () => {
    interacting.current = false;
    setOpen(false);
  };
  useCloseOnEscape(open, () => {
    trigger.current?.focus();
    close();
  });

  const launch = (options: ConversationGroupLaunch) => {
    if (launchDisabled || launchInFlight.current) return;
    launchInFlight.current = true;
    const path = getCurrentPath?.() ?? currentPath;
    create
      .mutateAsync(options)
      .then((id) => {
        if ((getCurrentPath?.() ?? currentPath) === path) {
          close();
          navigate(`/conversations/${id}`);
        }
      })
      .catch(() => {
        // The menu renders the mutation error.
      })
      .finally(() => {
        launchInFlight.current = false;
      });
  };

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    close();
  }, [backend.id, orgId, backend.connectionRevision]);

  useEffect(() => {
    if (!open) return undefined;
    // React capture also sees interactions in the shared list's portaled menus.
    const handleOutsideClick = (event: MouseEvent) => {
      if (insideClick.current !== event) close();
      insideClick.current = null;
    };
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, [open]);

  return (
    <div
      ref={root}
      className="relative shrink-0"
      onClickCapture={(event) => {
        insideClick.current = event.nativeEvent;
        interacting.current = true;
      }}
      onContextMenuCapture={() => {
        interacting.current = true;
      }}
      onMouseEnter={() => {
        hovered.current = true;
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={() => {
        hovered.current = false;
        cancelClose();
        timer.current = setTimeout(() => {
          if (
            !interacting.current &&
            !root.current?.contains(document.activeElement)
          )
            close();
        }, CLOSE_DELAY_MS);
      }}
      onFocus={() => {
        cancelClose();
        setOpen(true);
      }}
      onBlur={(event) => {
        if (
          !hovered.current &&
          !interacting.current &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          close();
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
          className="dialog-scroll-height absolute left-0 top-full z-50 mt-1 flex h-96 w-80 max-w-full flex-col rounded-lg border border-border-input bg-canvas-base pl-2.5 shadow-lg"
        >
          <div className="min-h-0 flex-1">
            <ConversationPanel
              key={profileId}
              profileScope={{
                id: profileId,
                title: t(I18nKey.MICHO$SESSIONS),
                headerAction: (
                  <button
                    type="button"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-raised hover:text-contrast focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={t(I18nKey.MICHO$NEW_CHAT)}
                    title={t(I18nKey.MICHO$NEW_CHAT)}
                    disabled={launchDisabled}
                    onClick={() => launch({})}
                  >
                    <Plus className="size-4" aria-hidden />
                  </button>
                ),
                launchDisabled,
                onLaunch: launch,
                onNavigate: close,
              }}
            />
          </div>
          {(profile.isError || create.isError) && (
            <p
              role="alert"
              className="border-t px-3 py-2 text-xs text-status-error"
            >
              {t(I18nKey.ERROR$GENERIC)}
            </p>
          )}
          {profileMissing && (
            <p
              role="status"
              className="border-t px-3 py-2 text-xs text-status-error"
            >
              {t(I18nKey.MICHO$PROFILE_UNAVAILABLE)}
            </p>
          )}
          <NavigationLink
            to={MICHO_SETTINGS_PATH}
            onClick={close}
            className="border-t px-3 py-2 text-xs"
          >
            {t(I18nKey.SETTINGS$TITLE)}
          </NavigationLink>
        </section>
      )}
    </div>
  );
}
