import { useTranslation } from "react-i18next";
import { NavigationLink } from "#/components/shared/navigation-link";
import { I18nKey } from "#/i18n/declaration";
import { cn } from "#/utils/utils";

const DEFAULT_LOGO_WIDTH = 46;
const DEFAULT_LOGO_HEIGHT = 30;

export type OpenHandsLogoButtonProps = {
  className?: string;
  /** Applied to the logo image (e.g. `max-w-none` so narrow flex slots do not clamp it). */
  logoClassName?: string;
  logoSrc?: string;
  logoWidth?: number;
  logoHeight?: number;
  to?: string;
  ariaLabel?: string;
  notificationDot?: boolean;
};

export function OpenHandsLogoButton({
  className,
  logoClassName,
  logoSrc = "/branding/micho-mark-black.png",
  logoWidth = DEFAULT_LOGO_WIDTH,
  logoHeight = DEFAULT_LOGO_HEIGHT,
  to = "/conversations",
  ariaLabel,
  notificationDot = false,
}: OpenHandsLogoButtonProps = {}) {
  const { t } = useTranslation("openhands");

  const resolvedAriaLabel = ariaLabel ?? t(I18nKey.BRANDING$OPENHANDS_LOGO);
  const isMichoMark = logoSrc === "/branding/micho-mark-black.png";

  return (
    <NavigationLink
      to={to}
      aria-label={resolvedAriaLabel}
      className={cn("inline-flex", className, notificationDot && "relative")}
    >
      <img
        src={logoSrc}
        alt=""
        width={logoWidth}
        height={logoHeight}
        className={cn(
          "micho-avatar shrink-0 object-contain",
          isMichoMark && "dark:invert",
          logoClassName,
        )}
      />
      {notificationDot ? (
        <span
          data-testid="micho-sidebar-notification-dot"
          role="status"
          aria-label={t(I18nKey.MICHO$UNREAD_CARE)}
          className="absolute right-0.5 top-0.5 size-2 rounded-full bg-status-error ring-2 ring-canvas-base"
        />
      ) : null}
    </NavigationLink>
  );
}
