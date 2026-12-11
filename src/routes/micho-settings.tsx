import { MichoCompanionPanel } from "#/components/features/settings/micho/micho-companion-panel";

// The companion panel supplies this page's title and privacy explanation.
export const handle = { hideTitle: true };

export default function MichoSettings() {
  return <MichoCompanionPanel />;
}
