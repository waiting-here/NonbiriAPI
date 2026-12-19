// Number() can move a decimal onto the nearest integer or step. Compare the
// decimal the user supplied with the one we would actually send as JSON.
function decimal(text: string) {
  const match = /^([+-]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (!match || (!match[2] && !match[3])) return null;
  const [, sign, whole, fraction = '', power = '0'] = match;
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  const exponent = Number(power) - fraction.length + (digits.length - end);
  return (sign === '-' ? '-' : '') + digits.slice(0, end) + 'e' + exponent;
}

export function parseInputNumber(raw: string): number | null {
  const text = raw.trim();
  const value = Number(text);
  if (!Number.isFinite(value) || decimal(text) !== decimal(String(value))) return null;
  return value === 0 ? 0 : value;
}
