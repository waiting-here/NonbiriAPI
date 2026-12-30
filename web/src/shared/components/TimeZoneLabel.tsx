import { Fragment } from 'react';
import { Trans, useTranslation } from 'react-i18next';

function wrapZone(text: string) {
  // Prefer the existing separators in IANA names without adding characters to copied text.
  return text.split(/([/_])/u).map((part, index) => (
    <Fragment key={index}>
      {part}
      {part === '/' || part === '_' ? <wbr /> : null}
    </Fragment>
  ));
}

export function UtcFilterNotice({ browserZone }: { browserZone: string | null }) {
  const { t } = useTranslation();
  return browserZone ? (
    wrapZone(t('common.time.utcFilters', { zone: browserZone }))
  ) : (
    <TimeZoneLabel zone="UTC" />
  );
}

export function TimeZoneLabel({ zone, local = false }: { zone: string; local?: boolean }) {
  const { t } = useTranslation();
  if (local) return wrapZone(t('common.time.localZone', { zone }));
  return (
    <span>
      <Trans
        i18nKey="common.time.zone"
        components={{ offset: <bdi className="time-zone-offset">{zone}</bdi> }}
      />
    </span>
  );
}
