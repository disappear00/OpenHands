import { createContext, useContext } from "react";

/** Presentation only: conversation/profile services retain all durable state. */
export const MichoConversationContext = createContext(false);

export function useMichoConversationPresentation() {
  return useContext(MichoConversationContext);
}
