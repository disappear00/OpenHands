import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface MichoReadStore {
  readIntentIds: Record<string, string[]>;
  markRead: (conversationId: string, intentIds: string[]) => void;
}

const STORAGE_KEY = "openhands-micho-read-intents";

// The old read-at timestamp is not migrated: it also recorded automatic reads,
// and cannot distinguish unseen care from care the user actually opened.
export const useMichoReadStore = create<MichoReadStore>()(
  persist(
    (set) => ({
      readIntentIds: {},
      markRead: (conversationId, intentIds) =>
        set((state) => {
          const previous = state.readIntentIds[conversationId] ?? [];
          const ids = [...new Set([...previous, ...intentIds])];
          if (ids.length === previous.length) return state;
          return {
            readIntentIds: { ...state.readIntentIds, [conversationId]: ids },
          };
        }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ readIntentIds }) => ({ readIntentIds }),
    },
  ),
);
