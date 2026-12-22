import { useEffect, useEffectEvent, useState } from 'react';

// Accessing localStorage itself can throw when the browser blocks storage.
export function readDismissal(key: string): boolean | null {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return null;
  }
}

function writeDismissal(key: string, hidden: boolean) {
  try {
    if (hidden) window.localStorage.setItem(key, '1');
    else window.localStorage.removeItem(key);
    return readDismissal(key) === hidden;
  } catch {
    return false;
  }
}

interface Preferences {
  account: string | undefined;
  temporary: Set<string>;
  restored?: string;
  failed?: string;
}

export function useAnnouncementPreferences(account: string | undefined, onRestore?: () => void) {
  const [state, setState] = useState<Preferences>(() => ({ account, temporary: new Set() }));
  if (state.account !== account) setState({ account, temporary: new Set() });
  const restoredElsewhere = useEffectEvent(() => onRestore?.());
  useEffect(() => {
    if (!account) return;
    const change = (event: StorageEvent) => {
      const { key } = event;
      if (
        key !== null &&
        (!key.startsWith('nonbiri:announcement-dismissed:') || key.split(':')[3] !== account)
      )
        return;
      setState((previous) => {
        const temporary = new Set(previous.temporary);
        if (key === null) temporary.clear();
        else temporary.delete(key);
        return { account, temporary };
      });
      // A restored summary may precede the first page still in the home
      // cache. Only the home reader needs to check the head of that feed.
      if (event.newValue !== '1') restoredElsewhere();
    };
    const resume = () => {
      if (document.visibilityState !== 'hidden')
        setState((previous) => ({ ...previous, temporary: new Set(previous.temporary) }));
    };
    window.addEventListener('storage', change);
    window.addEventListener('pageshow', resume);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('storage', change);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [account]);

  const hide = (key: string) => {
    const saved = writeDismissal(key, true);
    setState((previous) => {
      const temporary = new Set(previous.temporary);
      if (!saved) temporary.add(key);
      return { account, temporary };
    });
  };
  const restore = (key: string) => {
    const saved = writeDismissal(key, false);
    setState({ account, temporary: new Set(), ...(saved ? { restored: key } : { failed: key }) });
  };
  return { ...state, hide, restore };
}
