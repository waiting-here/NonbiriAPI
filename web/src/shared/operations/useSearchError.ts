import { useTranslation } from 'react-i18next';
import {
  exceedsSearchLimit,
  validManagementSearch,
  type SearchLimit,
} from '@shared/utils/textLimits';

/** Check the exact text a search would send, including any caller-specific trimming. */
export function useSearchError(query: string, limit: SearchLimit = 128) {
  const { t } = useTranslation();
  if (validManagementSearch(query, limit)) return undefined;
  if (query.includes('\t')) return t('common.searchTab');
  if (!exceedsSearchLimit(query, limit)) return t('common.searchCharacters');
  return typeof limit === 'number'
    ? t('common.searchTooLong', { limit })
    : t('common.searchTooManyBytes', { limit: limit.bytes });
}
