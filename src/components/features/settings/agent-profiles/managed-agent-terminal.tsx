import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";
import { BrandButton } from "#/components/features/settings/brand-button";
import { ModalBackdrop } from "#/components/shared/modals/modal-backdrop";
import { ModalBody } from "#/components/shared/modals/modal-body";
import { ModalCloseButton } from "#/components/shared/modals/modal-close-button";
import { useColorTheme } from "#/hooks/use-color-theme";
import { getManagedAgentBridge } from "#/utils/desktop-shell";
import { getTerminalTheme } from "#/themes/terminal-themes";

interface ManagedAgentTerminalProps {
  providerKey: string;
  agentName: string;
  onClose: () => void;
}

function terminalForeground(host: HTMLDivElement): string {
  const probe = host.ownerDocument.createElement("span");
  probe.style.color = "var(--oh-surface-foreground)";
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  host.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color || getComputedStyle(host).color;
}

export function ManagedAgentTerminal({
  providerKey,
  agentName,
  onClose,
}: ManagedAgentTerminalProps) {
  const { t } = useTranslation("openhands");
  const colorTheme = useColorTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const sessionRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const bridge = getManagedAgentBridge();
    const host = hostRef.current;
    if (!bridge || !host) return undefined;

    const terminal = new Terminal({
      fontFamily: "Menlo, Monaco, 'Courier New', monospace",
      fontSize: 14,
      convertEol: true,
      cursorBlink: true,
      theme: getTerminalTheme(colorTheme, terminalForeground(host)),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    fit.fit();
    terminalRef.current = terminal;

    const unsubscribeData = bridge.onData((sessionId, data) => {
      if (sessionId === sessionRef.current) terminal.write(data);
    });
    const unsubscribeError = bridge.onError((sessionId, message) => {
      if (sessionId === sessionRef.current) setError(message);
    });
    const unsubscribeExit = bridge.onExit((sessionId, code) => {
      if (sessionId === sessionRef.current) {
        terminal.write(`\r\n[process exited: ${code}]\r\n`);
        sessionRef.current = null;
      }
    });
    const dataSubscription = terminal.onData((data) => {
      const sessionId = sessionRef.current;
      if (sessionId) void bridge.write(sessionId, data);
    });

    const resizeObserver = new ResizeObserver(() => fit.fit());
    resizeObserver.observe(host);
    void bridge
      .start(providerKey)
      .then(({ sessionId }) => {
        sessionRef.current = sessionId;
        terminal.focus();
      })
      .catch((startError: unknown) => {
        setError(
          startError instanceof Error ? startError.message : String(startError),
        );
      });

    return () => {
      resizeObserver.disconnect();
      dataSubscription.dispose();
      unsubscribeData();
      unsubscribeError();
      unsubscribeExit();
      if (sessionRef.current) void bridge.stop(sessionRef.current);
      sessionRef.current = null;
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [colorTheme, providerKey]);

  return (
    <ModalBackdrop onClose={onClose} closeOnBackdropClick={false}>
      <ModalBody width="xl" testID="managed-agent-terminal">
        <div className="flex w-full items-center justify-between">
          <h2 className="text-base font-medium text-contrast">{agentName}</h2>
          <ModalCloseButton onClose={onClose} />
        </div>
        <div
          ref={hostRef}
          className="h-112 w-full overflow-hidden rounded-md bg-black p-2"
          role="application"
          aria-label={agentName}
        />
        {error ? (
          <p className="w-full text-sm text-feedback-error">{error}</p>
        ) : null}
        <BrandButton type="button" variant="secondary" onClick={onClose}>
          {t(I18nKey.BUTTON$CLOSE)}
        </BrandButton>
      </ModalBody>
    </ModalBackdrop>
  );
}
