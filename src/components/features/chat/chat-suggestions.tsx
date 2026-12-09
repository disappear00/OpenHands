import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "framer-motion";
import { Suggestions } from "#/components/features/suggestions/suggestions";
import { I18nKey } from "#/i18n/declaration";
import { SUGGESTIONS } from "#/utils/suggestions";
import { useConversationStore } from "#/stores/conversation-store";
import { AgentState } from "#/types/agent-state";

interface ChatSuggestionsProps {
  onSuggestionsClick: (value: string) => void;
  agentState?: AgentState | null;
}

export function ChatSuggestions({
  onSuggestionsClick,
  agentState = null,
}: ChatSuggestionsProps) {
  const { t } = useTranslation("openhands");
  const { shouldHideSuggestions } = useConversationStore();

  return (
    <AnimatePresence>
      {!shouldHideSuggestions && (
        <motion.div
          data-testid="chat-suggestions"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3, ease: "easeInOut" }}
          className="pointer-events-none absolute inset-x-4 bottom-37.75 top-0 flex flex-col items-center justify-center md:inset-x-8"
        >
          {/* The overlay spans the chat body; only its content takes clicks, so
            a session group above it stays usable. */}
          <div className="flex w-full flex-col items-center rounded-xl p-4">
            <div
              className={`micho-avatar-stage micho-avatar-stage-${agentState ?? "idle"}`}
            >
              <img
                src="/branding/agent-avatar-square.png"
                alt={t(I18nKey.BRANDING$OPENHANDS_LOGO)}
                className="micho-avatar micho-avatar-hero h-32 w-32 rounded-full object-cover shadow-sm"
              />
            </div>
            <span className="text-base font-semibold leading-5 text-contrast">
              {t(I18nKey.BRANDING$OPENHANDS)}
            </span>
            <span className="mt-1 pb-4 text-sm text-muted">
              {t(I18nKey.BRANDING$TAGLINE)}
            </span>
            <span className="pb-6 text-title font-medium leading-5 text-contrast">
              {t(I18nKey.LANDING$TITLE)}
            </span>
          </div>
          <div className="pointer-events-auto">
            <Suggestions
              suggestions={Object.entries(SUGGESTIONS.repo)
                .slice(0, 4)
                .map(([label, value]) => ({
                  label,
                  value,
                }))}
              onSuggestionClick={onSuggestionsClick}
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
