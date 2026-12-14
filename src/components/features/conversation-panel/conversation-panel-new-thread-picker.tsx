import { useTranslation } from "react-i18next";
import { FolderPlus } from "lucide-react";
import { I18nKey } from "#/i18n/declaration";
import { cn } from "#/utils/utils";
import {
  LocalNewConversationMenu,
  type LocalNewConversationMenuProps,
} from "./local-new-conversation-menu";

const triggerClassName = cn(
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md",
  "text-muted transition-colors",
  "hover:bg-surface-raised hover:text-contrast",
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border",
  "disabled:cursor-not-allowed disabled:opacity-50",
);

/**
 * Compact "new thread folder" control for the conversation panel header.
 * Opens the local workspace picker used by the sidebar new-conversation flow.
 */
export function ConversationPanelNewThreadPicker({
  onLaunch,
  launchDisabled,
  label,
}: Pick<LocalNewConversationMenuProps, "onLaunch" | "launchDisabled"> & {
  label?: string;
}) {
  const { t } = useTranslation("openhands");
  const ariaLabel =
    label ?? t(I18nKey.CONVERSATION_PANEL$NEW_THREAD_FOLDER_ARIA);

  const triggerIcon = (
    <FolderPlus className="h-4 w-4 shrink-0" aria-hidden strokeWidth={2} />
  );

  return (
    <LocalNewConversationMenu
      useFixedPlacement
      popoverTestId="conversation-panel-new-thread-popover"
      popoverClassName=""
      onLaunch={onLaunch}
      launchDisabled={launchDisabled}
      trigger={({
        onClick,
        "aria-expanded": expanded,
        disabled,
        "aria-haspopup": hasPopup,
      }) => (
        <button
          type="button"
          className={triggerClassName}
          aria-label={ariaLabel}
          aria-expanded={expanded}
          aria-haspopup={hasPopup}
          disabled={disabled}
          data-testid="conversation-panel-new-thread-picker"
          onClick={onClick}
        >
          {triggerIcon}
        </button>
      )}
    />
  );
}
