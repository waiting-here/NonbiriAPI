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

export type SearchLimit = number | { bytes: number };

export function exceedsSearchLimit(value: string, limit: SearchLimit): boolean {
  if (typeof limit === 'number') return exceedsCodePointLimit(value, limit);
  return value.length > limit.bytes || new TextEncoder().encode(value).byteLength > limit.bytes;
}

export function hasForbiddenScalar(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- C0, C1 and unpaired surrogates.
  return /[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value);
}

/** The server's exact text fields preserve internal spacing and Unicode spelling. */
export function exactTextIssue(value: string, maximum: number) {
  if (exceedsCodePointLimit(value, maximum)) return 'length';
  if (hasForbiddenScalar(value)) return 'characters';
  if (/^\p{White_Space}|\p{White_Space}$/u.test(value)) return 'space';
  return null;
}

/** Go's canonical JSON encodes these characters as six ASCII bytes each. */
export function canonicalJSONBytes(json: string) {
  return new TextEncoder().encode(json.replace(/[<>&\u2028\u2029]/g, '\\u0000')).byteLength;
}

function validManagementText(value: string, maximum: SearchLimit): boolean {
  return !exceedsSearchLimit(value, maximum) && !hasForbiddenScalar(value);
}

export function validManagementSearch(value: string, maximum: SearchLimit = 128): boolean {
  return validManagementText(value, maximum);
}

/** Validate the exact string used for review and submission. */
export function managementReason(value: string, maximum = 1024): string | null {
  const reason = value.trim();
  return reason && validManagementText(reason, maximum) ? reason : null;
}
