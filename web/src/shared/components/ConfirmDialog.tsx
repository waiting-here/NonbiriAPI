import { ModalSurface } from './OverlaySurface';
import { Button } from '@shared/components/ui/Button';
import { Fragment, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

// Give long labels such as account deletion word boundaries without changing
// their accessible name. A short action or a caller with its own markup is intact.
function actionLabel(label: ReactNode) {
  if (
    typeof label !== 'string' ||
    !/^\p{Script=Han}{5,}$/u.test(label) ||
    typeof Intl.Segmenter !== 'function'
  )
    return label;
  const words = new Intl.Segmenter('zh', { granularity: 'word' }).segment(label);
  return (
    <span>
      {Array.from(words, ({ segment, index }) => (
        <Fragment key={index}>
          {index > 0 ? <wbr /> : null}
          {segment}
        </Fragment>
      ))}
    </span>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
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
