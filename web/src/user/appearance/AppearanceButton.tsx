import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/Button';
import { Icon } from '@shared/components/Icon';
import { useOptionalAppearance } from './context';

const Options = lazy(() =>
  import('./AppearanceOptions').then((module) => ({ default: module.AppearanceOptions })),
);

export function AppearanceButton() {
  const { t } = useTranslation();
  const appearance = useOptionalAppearance();
  const [requested, setRequested] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!requested || open) return;
    // Coming back from the viewer opens the sheet from a dialog that then
    // disappears. Fall back to the original trigger if focus was lost.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, requested]);
  if (!appearance) return null;
  return (
    <div className="nb-appearance-control">
      <Button
        ref={trigger}
        variant="ghost"
        title={t('user.appearance.title')}
        aria-expanded={open}
        onClick={() => {
          setRequested(true);
          setOpen(true);
        }}
      >
        <Icon name="palette" />
        <span className="nb-appearance-control__label">{t('user.appearance.title')}</span>
      </Button>
      {requested && (
        <Suspense fallback={<span role="status">{t('common.loading')}</span>}>
          <Options open={open} setOpen={setOpen} />
        </Suspense>
      )}
    </div>
  );
}
