import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { isNotFoundError } from '@shared/query/http';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Note } from '@shared/components/ui';
import { CoreErrorPanel, CoreLoading } from './components';
import { useCoreCopy } from './copy';
import type { KeyReview, useKeyRemovalReview } from './useKeyRemovalReview';

export function KeyRemovalDialog({
  review,
  changed,
  retrying,
  busy,
  begin,
  onCancel,
  onConfirm,
  children,
}: {
  review: ReturnType<typeof useKeyRemovalReview>;
  changed: boolean;
  retrying: boolean;
  busy: boolean;
  begin: (kind: KeyReview['kind']) => void;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const { t } = useCoreCopy();
  const { t: ui } = useTranslation();
  const { target, credential } = review;
  if (!target || !review.open) return null;
  const purge = target.kind === 'purge';
  const removed = !target.available && isNotFoundError(review.error);
  const action = purge ? ui('user.services.purgeKey') : t('endpoints.deleteKey');
  const label = credential?.note || target.label;
  const display = credential
    ? [credential.display_head, credential.display_tail].filter(Boolean).join('…')
    : target.display;
  return (
    <ConfirmDialog
      open
      title={
        purge
          ? ui('user.services.purgeKeyTitle')
          : target.available
            ? t('endpoints.deleteKeyTitle')
            : ui('user.services.checkKey')
      }
      description={
        <div className="nb-stack nb-stack--sm">
          <strong>
            {label} · {display}
          </strong>
          <span>{purge ? target.service || target.endpoint : target.endpoint}</span>
          {removed && <span>{ui('user.services.keyRemoved')}</span>}
          {!target.available && credential && !changed && (
            <span>
              {credential.enabled
                ? ui('user.services.keyPresent')
                : ui('user.services.keyInactive')}
            </span>
          )}
          <span>
            {purge
              ? ui('user.services.purgeKeyBody')
              : target.available
                ? t('endpoints.deleteKeyBody')
                : ui('user.services.cleanUnavailableBody')}
          </span>
        </div>
      }
      confirmLabel={retrying ? t('common.retrySame') : action}
      confirmDisabled={changed || review.loading || (purge && !credential)}
      danger
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      {review.loading && <CoreLoading compact />}
      {review.error != null && !removed && (
        <CoreErrorPanel
          compact
          error={review.error}
          onRetry={retrying ? undefined : () => begin(target.kind)}
        />
      )}
      {!target.available && credential?.connection_id && !changed && !busy && !retrying && (
        <div>
          <Link
            className="nb-btn nb-btn--secondary"
            to={
              '/endpoints?connection_id=' +
              encodeURIComponent(credential.connection_id) +
              '&connection_view=credentials&credential_id=' +
              encodeURIComponent(credential.id)
            }
          >
            {ui('user.services.openKeySettings')}
          </Link>
        </div>
      )}
      {changed ? (
        <p className="core-inline-warning" role="alert">
          {t('common.removeChanged')}
        </p>
      ) : (
        children
      )}
      {!purge && target.available && target.credentialId && !retrying && !changed && (
        <div className="nb-stack nb-stack--sm">
          <Note>{ui('user.services.unlinkVsPurgeHint')}</Note>
          <div>
            <button
              type="button"
              className="nb-btn nb-btn--danger-outline nb-btn--sm"
              disabled={busy}
              onClick={() => begin('purge')}
            >
              {ui('user.services.purgeKey')}
            </button>
          </div>
        </div>
      )}
    </ConfirmDialog>
  );
}
