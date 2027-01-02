import { ModalSurface } from './OverlaySurface';
import { Button } from '@shared/components/ui/Button';
import { actionLabel } from './actionLabel';
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  triggerRef?: RefObject<HTMLElement | null>;
  busy?: boolean;
  confirmDisabled?: boolean;
  danger?: boolean;
  showClose?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  returnFocusRef,
  triggerRef,
  busy = false,
  confirmDisabled = false,
  danger = false,
  showClose = false,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    // When actions follow a long, scrolling warning, start on the dialog
    // itself. Tabbing must not skip an offscreen Cancel and land on Confirm.
    const cancel = cancelRef.current;
    const dialog = cancel?.closest('[role="alertdialog"]');
    initialFocusRef.current =
      open &&
      cancel &&
      dialog &&
      cancel.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom + 1
        ? cancel
        : null;
  }, [open]);

  if (!open) return null;

  return (
    <ModalSurface
      open={open}
      onClose={onCancel}
      busy={busy}
      initialFocusRef={initialFocusRef}
      returnFocusRef={returnFocusRef}
      triggerRef={triggerRef}
      className="dialog nb-dialog"
      backdropClassName="dialog-backdrop nb-dialog-backdrop nb-confirm-backdrop"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <div className="nb-dialog__scroll">
        <div className="dialog-title-row">
          <h2 id={titleId}>{title}</h2>
          {showClose ? (
            <Button
              type="button"
              variant="ghost"
              className="dialog-close"
              aria-label={t('common.close')}
              disabled={busy}
              onClick={onCancel}
            >
              ×
            </Button>
          ) : null}
        </div>
        <div id={descriptionId} className="dialog-description">
          {description}
        </div>
        {children ? <div className="dialog-body">{children}</div> : null}
      </div>
      <div className="dialog-actions nb-dialog-actions">
        <Button ref={cancelRef} type="button" onClick={onCancel} disabled={busy}>
          {actionLabel(cancelLabel ?? t('common.cancel'))}
        </Button>
        <Button
          type="button"
          variant={danger ? 'danger' : 'primary'}
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
        >
          {busy ? t('common.working') : actionLabel(confirmLabel)}
        </Button>
      </div>
    </ModalSurface>
  );
}
