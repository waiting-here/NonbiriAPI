import { milliStringToDisplayInput } from './economyInput';

export function exactCreditDisplay(milliCredits: string): string | null {
  const display = milliStringToDisplayInput(milliCredits);
  return display === '' && milliCredits !== '0' ? null : display;
}
