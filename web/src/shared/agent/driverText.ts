import type { TFunction } from 'i18next';
import type { DriverSettings } from './api';

const encoder = new TextEncoder();
// Model names and addresses are trimmed by Go. Profile names have
// already been trimmed by profileUpdate before the server counts bytes.
function trimmedBytes(value: string) {
  const start = value.search(/\P{White_Space}/u);
  if (start < 0) return 0;
  let end = value.length;
  while (end > start && /\p{White_Space}/u.test(value[end - 1]!)) end--;
  return encoder.encode(value.slice(start, end)).length;
}

export function driverTextErrors(t: TFunction, source: DriverSettings, profileName?: string) {
  const check = (bytes: number, limit: number) =>
    bytes > limit ? t('common.agent.sourceBytes', { bytes, limit }) : undefined;
  const name = profileName?.trim();
  const nameError =
    name === ''
      ? t('common.agent.sourceNameRequired')
      : name
        ? check(encoder.encode(name).length, 200)
        : undefined;
  const modelError = check(trimmedBytes(source.model), 512);
  const urlError =
    profileName === undefined ? check(trimmedBytes(source.base_url), 4096) : undefined;
  return { nameError, modelError, urlError, invalid: Boolean(nameError || modelError || urlError) };
}
