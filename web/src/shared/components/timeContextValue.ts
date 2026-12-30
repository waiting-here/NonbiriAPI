import { createContext, useContext } from 'react';
import { browserTimeContext, type TimeContext } from '../time';

// Browser zone changes are presentation state, independent of the site's offset response.
export type DisplayTime = TimeContext & { browserZone?: string | null };
export const browserContext = browserTimeContext();
export const unavailableSiteContext: TimeContext = { mode: 'site', offset_minutes: null };
export const DisplayTimeContext = createContext<DisplayTime>(browserContext);

export function useDisplayTimeContext(): DisplayTime {
  return useContext(DisplayTimeContext);
}

export function useSiteTimeOffset(): number | null {
  const context = useDisplayTimeContext();
  return context.mode === 'site' ? context.offset_minutes : null;
}
