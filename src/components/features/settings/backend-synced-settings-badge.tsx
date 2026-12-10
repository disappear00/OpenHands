import { useTranslation } from "react-i18next";
import { Typography } from "#/ui/typography";
import { I18nKey } from "#/i18n/declaration";
import { useActiveBackend } from "#/contexts/active-backend-context";

function useActiveBackendDisplayName(): string {
  const active = useActiveBackend();
  return active.backend.name;
}

export function BackendSyncedSettingsBadge() {
  const { t } = useTranslation();
  const active = useActiveBackend();
  const name = useActiveBackendDisplayName();

  return (
    <div
      data-testid="backend-synced-settings-badge"
      className="flex items-center"
    >
      <Typography.Text className="text-2xs font-medium text-text-secondary leading-5">
        {t(I18nKey.SETTINGS$BACKEND_SYNCED_BADGE, {
          name,
          host: active.backend.host,
          interpolation: { escapeValue: false },
        })}
      </Typography.Text>
    </div>
  );
}
