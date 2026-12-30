import { Fragment } from 'react';
import { Trans, useTranslation } from 'react-i18next';

export function TimeZoneLabel({ zone, local = false }: { zone: string; local?: boolean }) {
  const { t } = useTranslation();
  if (local) {
    // Prefer the existing separators in IANA names without adding characters to copied text.
    return t('common.time.localZone', { zone })
      .split(/([/_])/u)
      .map((part, index) => (
        <Fragment key={index}>
          {part}
          {part === '/' || part === '_' ? <wbr /> : null}
        </Fragment>
      ));
  }
  return (
    <span>
      <Trans
        i18nKey="common.time.zone"
        components={{ offset: <bdi className="time-zone-offset">{zone}</bdi> }}
      />
    </span>
  );
}
