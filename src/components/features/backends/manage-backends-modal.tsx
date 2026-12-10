import React from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import { type Backend } from "#/api/backend-registry/types";
import { getMarsBridge } from "#/api/mars/mars-tunnel-backend";
import { BrandButton } from "#/components/features/settings/brand-button";
import { ConfirmationModal } from "#/components/shared/modals/confirmation-modal";
import { ModalBackdrop } from "#/components/shared/modals/modal-backdrop";
import {
  MODAL_MAX_WIDTH_VIEWPORT,
  modalWidthClassName,
} from "#/components/shared/modals/modal-body";
import { ModalCloseButton } from "#/components/shared/modals/modal-close-button";
import { useActiveBackendContext } from "#/contexts/active-backend-context";
import { useBackendsHealth } from "#/hooks/query/use-backends-health";
import { I18nKey } from "#/i18n/declaration";
import { cn } from "#/utils/utils";
import { modalTitleLgClassName } from "#/utils/modal-classes";
import { BackendFormModal } from "./backend-form-modal";
import { BackendRow } from "./backend-row";
import { ManagedAgentsView } from "./managed-agents/managed-agents-view";
import { MarsBackendRemovalModal } from "./managed-agents/mars-backend-removal-modal";
import { useBackendSwitchRedirect } from "./use-backend-switch-redirect";

interface ManageBackendsModalProps {
  onClose: () => void;
  /**
   * Recovery mode is used by the root unavailable-backend gate. There is no
   * app shell behind the modal, so dismiss controls would be misleading.
   */
  recoveryMode?: boolean;
  /** Open straight onto the DigitalOcean Managed Agents screen. */
  initialView?: ManageBackendsView;
}

export type ManageBackendsView = "backends" | "managed-agents";

interface PendingRemoval {
  id: string;
  name: string;
  marsSessionId?: string;
}

/**
 * Resolve the connected organization label for a backend row, mirroring the
 * per-org labelling used by the backend selector. Cloud API keys are bound to
 * a single org (legacy keys may expose several, joined here); local backends
 * and unresolved/errored lookups yield no label.
 */
export function ManageBackendsModal({
  onClose,
  recoveryMode = false,
  initialView = "backends",
}: ManageBackendsModalProps) {
  const { t } = useTranslation("openhands");
  const { backends, active, removeBackend, setActive } =
    useActiveBackendContext();
  const healthByBackendId = useBackendsHealth(backends, {
    probeDisabledOnce: true,
  });
  const modalTitle = t(I18nKey.BACKEND$MANAGE_TITLE);
  const [pendingRemoval, setPendingRemoval] =
    React.useState<PendingRemoval | null>(null);
  const [editingBackend, setEditingBackend] = React.useState<Backend | null>(
    null,
  );
  const [showAddForm, setShowAddForm] = React.useState(false);
  // The tunnel lives in the Electron main process, so the browser and library
  // builds have nothing to offer here.
  const showManagedAgents = getMarsBridge() !== null;
  const [view, setView] = React.useState<ManageBackendsView>(
    showManagedAgents ? initialView : "backends",
  );
  const handleConfirmRemoval = () => {
    if (!pendingRemoval) return;
    removeBackend(pendingRemoval.id);
    setPendingRemoval(null);
  };

  const redirectAfterSwitch = useBackendSwitchRedirect();

  const handleSelectBackend = React.useCallback(
    (backend: Backend) => {
      if (active.backend.id !== backend.id || active.orgId !== null) {
        // @spec BM-002 — Switching backends keeps the user on the same page
        redirectAfterSwitch();
        setActive(backend.id);
      }
      onClose();
    },
    [active.backend.id, active.orgId, onClose, redirectAfterSwitch, setActive],
  );

  // A modal stacked on top (removal confirmation, Add or Edit form) owns Escape
  // and outside clicks; closing this modal under it would unmount it, losing a
  // form draft or swallowing a refused destroy mid-stop.
  const isClosable =
    !recoveryMode &&
    pendingRemoval === null &&
    editingBackend === null &&
    !showAddForm;

  return (
    <>
      <ModalBackdrop
        onClose={isClosable ? onClose : undefined}
        closeOnEscape={isClosable}
        closeOnBackdropClick={isClosable}
        aria-label={modalTitle}
      >
        <div
          data-testid="manage-backends-modal"
          className={cn(
            "relative flex flex-col bg-surface border border-border rounded-xl",
            modalWidthClassName(view === "managed-agents" ? "xl" : "lg"),
            MODAL_MAX_WIDTH_VIEWPORT,
            view === "managed-agents"
              ? "managed-agents-dialog-height"
              : "backend-manager-height",
          )}
        >
          {recoveryMode ? null : (
            <ModalCloseButton
              onClose={onClose}
              testId="close-manage-backends-modal"
            />
          )}
          {view === "managed-agents" ? (
            <ManagedAgentsView
              onBack={() => setView("backends")}
              onDone={onClose}
            />
          ) : (
            <>
              <div className={cn("p-5", !recoveryMode && "pr-12")}>
                <h2 className={modalTitleLgClassName}>{modalTitle}</h2>
              </div>

              <div className="flex min-h-0 flex-1 flex-col px-5">
                <div
                  className="flex-1 overflow-auto rounded-md border border-border bg-surface-raised custom-scrollbar-always"
                  data-testid="manage-backends-list"
                >
                  {backends.length === 0 ? (
                    <p className="px-3 py-6 text-center text-sm text-text-secondary">
                      {t(I18nKey.BACKEND$MANAGE_EMPTY)}
                    </p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {backends.map((backend) => (
                        <BackendRow
                          key={backend.id}
                          backend={backend}
                          health={healthByBackendId[backend.id]}
                          onSelect={() => handleSelectBackend(backend)}
                          onEdit={() => setEditingBackend(backend)}
                          onRemove={() =>
                            setPendingRemoval({
                              id: backend.id,
                              name: backend.name,
                              marsSessionId: backend.marsSessionId,
                            })
                          }
                        />
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 p-5">
                <BrandButton
                  type="button"
                  variant={recoveryMode ? "primary" : "secondary"}
                  onClick={() => setShowAddForm(true)}
                  testId="manage-backends-add"
                  startContent={<Plus width={14} height={14} />}
                >
                  {t(I18nKey.BACKEND$ADD)}
                </BrandButton>
                {recoveryMode ? null : (
                  <BrandButton
                    type="button"
                    variant="primary"
                    onClick={onClose}
                    testId="manage-backends-done"
                  >
                    {t(I18nKey.HOME$DONE)}
                  </BrandButton>
                )}
              </div>
            </>
          )}
        </div>
      </ModalBackdrop>

      {showAddForm ? (
        <BackendFormModal
          mode="add"
          source="manage_backends_modal"
          onClose={() => setShowAddForm(false)}
        />
      ) : null}

      {editingBackend ? (
        <BackendFormModal
          mode="edit"
          backend={editingBackend}
          onClose={() => setEditingBackend(null)}
        />
      ) : null}

      {pendingRemoval?.marsSessionId ? (
        <MarsBackendRemovalModal
          name={pendingRemoval.name}
          sessionId={pendingRemoval.marsSessionId}
          onRemove={handleConfirmRemoval}
          onCancel={() => setPendingRemoval(null)}
        />
      ) : pendingRemoval ? (
        <ConfirmationModal
          text={t(I18nKey.BACKEND$REMOVE_CONFIRMATION, {
            name: pendingRemoval.name,
          })}
          onConfirm={handleConfirmRemoval}
          onCancel={() => setPendingRemoval(null)}
        />
      ) : null}
    </>
  );
}
