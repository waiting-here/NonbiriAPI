import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { focusAndReveal, useBatchStepFocus } from '@shared/operations/useDetailNavigation';
import { useDonationActionAccess } from './charity/donationActionAccess';
import { StewardPermissionNotice } from './StewardPermissionNotice';
import { ModelLimits } from './ModelLimits';
import { useTranslation } from 'react-i18next';
import { RecurringLimits, type RecurringLimitsProps } from './RecurringLimits';
import { copyForRecurringLimits } from './recurringLimitsCopy';

function QuotaAccessLost() {
  const notice = useRef<HTMLDivElement>(null);
  const trackStep = useBatchStepFocus();
  useLayoutEffect(() => {
    const target = notice.current;
    if (!target) return;
    const doc = target.ownerDocument;
    // After pointer submission WebKit can leave focus on the surrounding
    // detail panel. Respect focus on any control outside that ancestor chain.
    if (!doc.activeElement?.contains(target) || !doc.defaultView) return;
    // Removing an open editor can strand the explanation behind the header.
    // Never pull the reader back from another control or an offscreen result.
    const rect = target.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < doc.defaultView.innerHeight) focusAndReveal(target);
  }, []);
  return (
    <div className="quota-access-lost" tabIndex={-1} ref={notice} onFocus={trackStep}>
      <StewardPermissionNotice permission="donations.recurring" />
    </div>
  );
}

// The complete rule set is fetched only after this particular key is opened.
// Keep an opened editor mounted when folded so unresolved commands survive.
export function RecurringLimitsDisclosure({
  label,
  ...props
}: RecurringLimitsProps & { label?: string }) {
  const { i18n } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const { quotas } = useDonationActionAccess();
  const [denied, setDenied] = useState(false);
  const onQuotaDenied = useCallback(() => setDenied(true), []);
  if (props.role === 'steward' && !quotas) return null;
  if (denied && props.role === 'steward') return <QuotaAccessLost />;
  const copy = copyForRecurringLimits(i18n.language);
  return (
    <>
      <details
        className="nb-fold recurring-limits-disclosure"
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
          if (event.currentTarget.open) setLoaded(true);
        }}
      >
        <summary>
          <span className="nb-fold__title">
            <strong>
              {copy.title}
              {label ? ` · ${label}` : ''}
            </strong>
          </span>
        </summary>
        <div className="nb-fold__body">
          {loaded ? (
            <RecurringLimits {...props} visible={open} onQuotaDenied={onQuotaDenied} />
          ) : null}
        </div>
      </details>
      <ModelLimits {...props} onQuotaDenied={onQuotaDenied} />
    </>
  );
}
