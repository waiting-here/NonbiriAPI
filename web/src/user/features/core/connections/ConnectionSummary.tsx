import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Fold } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import type { Connection } from './types';
import './connection-summary.css';

export function ConnectionSummary({
  connection,
  to,
  showEntryCount = true,
}: {
  connection: Connection;
  to?: string;
  showEntryCount?: boolean;
}) {
  const { t } = useTranslation();
  const name = connection.display_name;
  const entry = connection.primary_entry;
  const notes = [...new Set([connection.note, entry?.note])].filter(
    (note): note is string => Boolean(note && note !== name),
  );
  return (
    <div className="connection-summary nb-stack nb-stack--sm">
      <strong className="connection-summary__name" title={name}>
        {to ? <Link to={to}>{name}</Link> : name}
      </strong>
      {entry ? (
        <span className="connection-summary__url mono nb-small nb-muted" title={entry.base_url}>
          {entry.base_url}
        </span>
      ) : null}
      {notes.map((note) => {
        const isLong = [...note].length > 160 || note.split('\n').length > 3;
        return isLong ? (
          <div className="connection-summary__note-group" key={note}>
            <span
              className="connection-summary__note connection-summary__note--clamped nb-small nb-muted"
              title={note}
            >
              {note}
            </span>
            <Fold
              plain
              lazy
              className="connection-summary__more"
              title={t('common.operations.management.details')}
            >
              <p className="connection-summary__note-full nb-small">{note}</p>
            </Fold>
          </div>
        ) : (
          <span className="connection-summary__note nb-small nb-muted" key={note} title={note}>
            {note}
          </span>
        );
      })}
      {showEntryCount && BigInt(connection.entry_count) > 1n ? (
        <span className="connection-summary__count nb-small nb-muted">
          {t('common.connections.entryCount', {
            count: formatCount(connection.entry_count).display,
          })}
        </span>
      ) : null}
    </div>
  );
}
