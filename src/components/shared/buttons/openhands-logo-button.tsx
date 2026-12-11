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
};

export function OpenHandsLogoButton({
  className,
  logoClassName,
  logoSrc = "/branding/micho-mark-black.png",
  logoWidth = DEFAULT_LOGO_WIDTH,
  logoHeight = DEFAULT_LOGO_HEIGHT,
}: OpenHandsLogoButtonProps = {}) {
  const { t } = useTranslation("openhands");

  const ariaLabel = t(I18nKey.BRANDING$OPENHANDS_LOGO);
  const isMichoMark = logoSrc === "/branding/micho-mark-black.png";

  return (
    <NavigationLink
      to="/conversations"
      aria-label={ariaLabel}
      className={cn(className)}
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
    </NavigationLink>
  );
}
