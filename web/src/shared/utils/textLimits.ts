/** UTF-16 offset after at most maximum Unicode code points. */
export function codePointEnd(value: string, maximum: number): number {
  if (value.length <= maximum) return value.length;
  let end = 0;
  let count = 0;
  for (const character of value) {
    if (count === maximum) break;
    end += character.length;
    count++;
  }
  return end;
}

export function exceedsCodePointLimit(value: string, maximum: number): boolean {
  return codePointEnd(value, maximum) !== value.length;
}

/** A management search accepts printable Unicode scalars, including astral characters. */
export function validManagementSearch(value: string, maximum = 128): boolean {
  // eslint-disable-next-line no-control-regex -- Search fields reject C0, C1 and unpaired surrogates.
  return !exceedsCodePointLimit(value, maximum) && !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value);
}
