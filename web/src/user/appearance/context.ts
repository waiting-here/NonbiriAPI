import { createContext, useContext } from 'react';
import catalog from '../../../../internal/appearance/catalog.json';

export const appearances = catalog;
export interface AppearanceState {
  selected: string;
  unlocked: string[];
  visible?: string[];
  moment?: string;
  moments?: string[];
  updated_at: number | null;
}
export interface AppearancePort {
  scope: string;
  load(signal?: AbortSignal): Promise<AppearanceState>;
  select(id: string, moment?: string): Promise<AppearanceState>;
}
export function eligibleMoment(state: AppearanceState) {
  return state.moments && !state.moments.includes(state.moment ?? '') ? undefined : state.moment;
}
export const appearanceKey = (scope: string) => ['user', 'appearance', scope] as const;
export const AppearanceContext = createContext<{
  state: AppearanceState;
  pending: boolean;
  error: unknown;
  saving: boolean;
  select(id: string, moment?: string): Promise<void>;
  refresh(): void;
} | null>(null);
export const useOptionalAppearance = () => useContext(AppearanceContext);
