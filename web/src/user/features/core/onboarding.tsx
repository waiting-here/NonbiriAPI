/* eslint-disable react-refresh/only-export-components -- Share the onboarding flags with their address control. */
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyStatus } from '@shared/components/CopyValue';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';

type OnboardingFlag = 'client' | 'hidden';
const memory = new Map<string, boolean>();
const listeners = new Set<() => void>();
function readFlag(accountId: string, flag: OnboardingFlag): boolean {
  const key = `nb.onboarding.${accountId}.${flag}`;
  if (memory.has(key)) return memory.get(key)!;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
export function markOnboarding(accountId: string, flag: OnboardingFlag, value = true) {
  const key = `nb.onboarding.${accountId}.${flag}`;
  memory.set(key, value);
  try {
    if (value) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
    memory.delete(key);
  } catch {
    // Keep the completion flag for this visit if browser storage is unavailable.
  }
  listeners.forEach((notify) => notify());
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener('storage', notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', notify);
  };
}
export function useOnboardingFlag(accountId: string, flag: OnboardingFlag) {
  return useSyncExternalStore(
    subscribe,
    () => readFlag(accountId, flag),
    () => false,
  );
}
export function apiAddress(): string {
  return `${window.location.origin}/v1`;
}
export function ApiAddressCopy({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const address = apiAddress();
  const { copy, copied, failed } = useCopyFeedback(address, accountId);
  return (
    <span className="nb-copy home-address-copy">
      <code>{address}</code>
      <button
        type="button"
        className="nb-btn nb-btn--secondary nb-btn--sm"
        aria-label={t('common.copyValue', { label: t('user.core.keys.apiAddress') })}
        onClick={() => {
          void copy().then((ok) => {
            if (ok) markOnboarding(accountId, 'client');
          });
        }}
      >
        {copied ? t('common.copied') : t('common.copy')}
      </button>
      <CopyStatus copied={copied} failed={failed} />
    </span>
  );
}
