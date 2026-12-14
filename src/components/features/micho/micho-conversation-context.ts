import { createContext, useContext } from "react";

/** Null while the conversation's profile is being identified. */
export const MichoConversationContext = createContext<boolean | null>(false);

export function useMichoConversationPresentation() {
  return useContext(MichoConversationContext) === true;
}

export function useConversationAgentLocked() {
  return useContext(MichoConversationContext) !== false;
}
