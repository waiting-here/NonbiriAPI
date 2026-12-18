import { Button } from '@shared/components/ui/Button';
import { useTranslation } from 'react-i18next';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';

export function CopyStatus({ copied, failed }: { copied: boolean; failed: boolean }) {
  const { t } = useTranslation();
  return (
    <span role="status" className={failed ? undefined : 'sr-only'}>
      {copied ? t('common.copied') : failed ? t('common.copyFailed') : ''}
    </span>
  );
}

export function CopyValue({
  value,
  label,
  showValue = true,
  variant = 'ghost',
}: {
  value: string;
  label: string;
  showValue?: boolean;
  /** `secondary` for a row's main action, such as copying a model name. */
  variant?: 'ghost' | 'secondary';
}) {
  const { t } = useTranslation();
  const { copy, copied, failed } = useCopyFeedback(value);
  return (
    <span className="nb-copy-value">
      {showValue ? <code>{value}</code> : null}
      <Button
        type="button"
        variant={variant}
        aria-label={t('common.copyValue', { label })}
        onClick={() => void copy()}
      >
        {copied ? t('common.copied') : t('common.copy')}
      </Button>
      <CopyStatus copied={copied} failed={failed} />
    </span>
  );
}
