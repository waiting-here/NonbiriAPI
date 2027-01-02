import { SimplePager } from '@shared/operations/SimplePager';
import { Fold } from '@shared/components/ui/Fold';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';

function display(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2) ?? String(value);
}

/** Allow breaks after underscores without changing selected text. Limit the
 * number of nodes produced by arbitrary field names or upstream codes. */
export function BreakableIdentifier({ value }: { value: string }) {
  const parts = value.split('_', 9);
  if (parts.length === 1 || parts.length === 9) return value;
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <>
          _<wbr />
        </>
      )}
      {part}
    </Fragment>
  ));
}

export function MessageField({ name, value }: { name: string; value: unknown }) {
  const { t } = useTranslation();
  const text = display(value);
  const long = text.length > 2000 || text.split('\n').length > 20;
  return (
    <div className="nb-message-field">
      <dt>
        <BreakableIdentifier value={name} />
      </dt>
      <dd>
        {long ? (
          <Fold plain title={t('common.messages.expand')}>
            <pre>{text}</pre>
          </Fold>
        ) : (
          <pre>{text}</pre>
        )}
      </dd>
    </div>
  );
}

/** Each message keeps its position and every original field. Values are text sinks. */
export function MessagesView({ messages }: { messages: readonly unknown[] }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(messages.length / 20));
  const shownPage = Math.min(page, pages);
  const start = (shownPage - 1) * 20;
  return (
    <section className="nb-messages" aria-label={t('common.messages.title')}>
      {messages.length === 0 ? <p>{t('common.messages.empty')}</p> : null}
      <ol start={start + 1}>
        {messages.slice(start, start + 20).map((message, index) => {
          const object =
            message !== null && typeof message === 'object' && !Array.isArray(message)
              ? (message as Record<string, unknown>)
              : null;
          return (
            <li key={start + index}>
              <h3>
                {t('common.messages.number', { number: start + index + 1 })}
                {typeof object?.role === 'string' ? <> · {object.role}</> : null}
              </h3>
              {object ? (
                <dl>
                  {Object.entries(object).map(([name, value]) => (
                    <MessageField key={name} name={name} value={value} />
                  ))}
                </dl>
              ) : (
                <Fold plain title={t('common.messages.original')}>
                  <pre>{display(message)}</pre>
                </Fold>
              )}
            </li>
          );
        })}
      </ol>
      {pages > 1 ? (
        <SimplePager
          page={shownPage}
          hasMore={shownPage < pages}
          onPrev={() => setPage(shownPage - 1)}
          onNext={() => setPage(shownPage + 1)}
          labels={{ previous: t('common.previous'), next: t('common.next') }}
        />
      ) : null}
    </section>
  );
}
