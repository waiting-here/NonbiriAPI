import { useState, type FocusEventHandler, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { maskedKey } from '@shared/operations/maskedKey';
import { Field, Fold } from './ui';
import './DonationKeyList.css';

interface KeyEntry {
  id: string;
  head: string;
  tail: string;
  source: string;
  note?: string;
}

export function DonationKeyFinder({
  entries,
  onChoose,
}: {
  entries: KeyEntry[];
  onChoose: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  if (entries.length < 2) return null;
  const filter = text.trim().toLowerCase();
  const matches = filter
    ? entries.filter(({ id, head, tail, source, note }) =>
        filter.startsWith('#')
          ? filter === '#' || `#${id}` === filter
          : [id, maskedKey(head, tail), source, note].some((part) =>
              part?.toLowerCase().includes(filter),
            ),
      )
    : [];
  function choose(entry: KeyEntry) {
    setText('');
    onChoose(entry.id);
  }
  return (
    <div className="donation-key-finder">
      <Field label={t('common.operations.charity.findKey')}>
        {(props) => (
          <input
            {...props}
            className="nb-input"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder={t('common.operations.charity.findKeyHint')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (matches.length === 1 && matches[0]) choose(matches[0]);
              }
            }}
          />
        )}
      </Field>
      {filter ? (
        matches.length ? (
          <ul className="donation-key-matches">
            {matches.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary"
                  onClick={() => choose(entry)}
                >
                  <strong>
                    #{entry.id} · <bdi>{maskedKey(entry.head, entry.tail)}</bdi>
                  </strong>
                  {entry.note ? <bdi>{entry.note}</bdi> : null}
                  <bdi className="nb-small">{entry.source}</bdi>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">{t('common.operations.charity.noMatchingKeys')}</p>
        )
      ) : null}
    </div>
  );
}

export type KeyLayout = 'standalone' | 'expanded' | 'compact';

export function keyLayout(total: number, shown: number): KeyLayout {
  if (total < 2) return 'standalone';
  return shown === 1 ? 'expanded' : 'compact';
}

export interface KeyTarget {
  selection: string;
  headingRef: Ref<HTMLHeadingElement>;
  onHeadingFocus: FocusEventHandler<HTMLHeadingElement>;
}

export function DonationKeyDetails({
  layout,
  finalThreshold,
  target,
  children,
}: {
  layout: KeyLayout;
  finalThreshold: string | null;
  target: KeyTarget | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const selection = target?.selection;
  const [panel, setPanel] = useState({
    layout,
    selection,
    open: Boolean(selection) || layout !== 'compact',
  });
  if (panel.selection !== selection || panel.layout !== layout) {
    setPanel({
      layout,
      selection,
      open: panel.open || layout === 'expanded' || Boolean(selection),
    });
  }
  if (layout === 'standalone') return children;
  return (
    <Fold
      plain
      lazy
      className="donation-key-details"
      open={panel.open}
      onOpenChange={(open) => setPanel({ ...panel, open })}
      title={t('common.operations.charity.keyDetails')}
      summary={
        !panel.open && finalThreshold !== null
          ? t('common.failurePolicy.atEnd', { value: finalThreshold })
          : null
      }
    >
      {children}
    </Fold>
  );
}
