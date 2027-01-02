import type { TFunction } from 'i18next';
import type { SessionHeaderFormat } from '@shared/sessionHeaders';

export function sessionHeaderLabels(t: TFunction): Record<SessionHeaderFormat, string> {
  return {
    uuid_v4: 'UUID v4',
    hex_32: t('common.operations.charity.sessionHeaders.hex'),
    opencode_session: t('common.operations.charity.sessionHeaders.opencodeSession'),
    opencode_message: t('common.operations.charity.sessionHeaders.opencodeMessage'),
    opencode_part: t('common.operations.charity.sessionHeaders.opencodePart'),
  };
}
