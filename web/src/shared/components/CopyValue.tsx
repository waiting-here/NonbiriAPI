import { withWordBreaks } from './messageText';
import { Button } from '@shared/components/ui/Button';
import { useTranslation } from 'react-i18next';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';

export function CopyStatus({ copied, failed }: { copied: boolean; failed: boolean }) {
  const { t } = useTranslation();
  return (
    <span role="status" className={failed ? undefined : 'sr-only'}>
      {copied
        ? t('common.copied')
        : failed
          ? withWordBreaks(t('common.copyFailed'), ['复制', '失败', '选中', '文字', '手动'])
          : ''}
    </span>
  );
}

export function ManualCopy({
  value,
  label,
  rows = 2,
}: {
  value: string;
  label: string;
  rows?: number;
}) {
  return (
    <textarea
      readOnly
      rows={rows}
      className="nb-textarea"
      aria-label={label}
      value={value}
      onFocus={(event) => {
        const field = event.currentTarget;
        field.select();
        // WebKit can collapse the selection after a pointer focus. Preserve any
        // partial selection the reader made and never take focus back.
        requestAnimationFrame(() => {
          if (
            field.ownerDocument.activeElement === field &&
            field.selectionStart === field.selectionEnd
          ) {
            field.select();
          }
        });
      }}
    />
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
  /** Use 'on-failure' only for public text that cannot otherwise be selected. */
  showValue?: boolean | 'on-failure';
  /** `secondary` for a row's main action, such as copying a model name. */
  variant?: 'ghost' | 'secondary';
}) {
  const { t } = useTranslation();
  const { copy, copied, failed } = useCopyFeedback(value);
  return (
    <span className="nb-copy-value">
      {showValue === true ? <code>{value}</code> : null}
      <Button
        type="button"
        variant={variant}
        aria-label={t('common.copyValue', { label })}
        onClick={() => void copy()}
      >
        {copied ? t('common.copied') : t('common.copy')}
      </Button>
      <CopyStatus copied={copied} failed={failed} />
      {failed && showValue === 'on-failure' ? <ManualCopy label={label} value={value} /> : null}
    </span>
  );
}
