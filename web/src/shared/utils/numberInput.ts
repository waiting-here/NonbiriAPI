/** Parse a base-ten draft without turning a blank or partial entry into zero. */
export function wholeNumberInput(raw: string, min: number, max: number): number | null {
  const text = raw.trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
