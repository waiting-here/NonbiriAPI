import { useState } from 'react';
import { Icon } from '@shared/components/Icon';
import { Button, Sheet } from '@shared/components/ui';
import { forGroup, type Criteria, type Report } from './report';
import { useStatsCopy } from './copy';
import { groupText } from './criteria';

export function CriteriaEditor({
  report,
  close,
  apply,
}: {
  report: Report;
  close: () => void;
  apply: (criteria: Criteria | null) => void;
}) {
  const copy = useStatsCopy();
  const { tr, label } = copy;
  const groups = report.groups;
  const [any, setAny] = useState(() => report.filter);
  const [index, setIndex] = useState(0);
  const excluded = index === -1;
  const selected = excluded ? any.without : any.any[index];
  const set = (keys: string[]) =>
    setAny(
      excluded
        ? { ...any, without: keys }
        : { ...any, any: any.any.map((row, i) => (i === index ? keys : row)) },
    );
  const update = (ids: string[]) => {
    const values = ids.every((id) => selected.includes(id))
      ? selected.filter((key) => !ids.includes(key))
      : [...new Set([...selected, ...ids])];
    set(values);
  };
  const missing = any.any.some((row) => !row.length);
  const conflict = !missing && any.any.some((row) => row.every((id) => any.without.includes(id)));
  const add = () => {
    setAny({ ...any, any: [...any.any, []] });
    setIndex(any.any.length);
  };
  const remove = () => {
    setAny({ ...any, any: any.any.filter((_, i) => i !== index) });
    setIndex(Math.max(0, index - 1));
  };
  const example = () => {
    setAny({ any: [forGroup(report, 'games'), forGroup(report, 'api')], without: [] });
    setIndex(0);
  };
  const clause = (ids: string[], i: number) => (
    <button
      type="button"
      key={i}
      className="activity-clause"
      aria-pressed={i === index}
      onClick={() => setIndex(i)}
    >
      <b>{i < 0 ? tr('exclude') : i === 0 ? tr('whom') : tr('and')}</b>
      <span>{groupText(ids, report, copy)}</span>
      <Icon name={i === index ? 'check' : 'filter'} />
    </button>
  );
  return (
    <Sheet
      open
      size="lg"
      title={tr('builderTitle')}
      closeLabel={tr('cancel')}
      onClose={close}
      footer={
        <div className="activity-actions">
          <Button variant="ghost" onClick={() => apply(null)}>
            {tr('reset')}
          </Button>
          <Button onClick={close}>{tr('cancel')}</Button>
          <Button variant="primary" disabled={missing || conflict} onClick={() => apply(any)}>
            {tr('apply')}
          </Button>
        </div>
      }
    >
      <div className="activity-builder nb-stack">
        <p>{tr('builderHelp')}</p>
        <Button variant="link" className="activity-example" onClick={example}>
          {tr('example')}
        </Button>
        <div className="activity-rules">
          {any.any.map(clause)}
          {any.without.length > 0 || excluded ? clause(any.without, -1) : null}
          <div className="activity-actions">
            <Button
              size="sm"
              onClick={add}
              disabled={missing || any.any.length >= report.categories.length}
            >
              <Icon name="plus" />
              {tr('newRule')}
            </Button>
            {!excluded && !any.without.length && (
              <Button size="sm" variant="ghost" onClick={() => setIndex(-1)}>
                {tr('excludeRule')}
              </Button>
            )}
          </div>
        </div>
        <div className="activity-pick">
          <div className="activity-heading">
            <h3>{excluded ? tr('excludeRule') : index === 0 ? tr('firstRule') : tr('nextRule')}</h3>
            <div className="activity-actions">
              <Button
                size="sm"
                variant="link"
                onClick={() => set(selected.length ? [] : report.categories.map((row) => row.key))}
              >
                {selected.length ? tr('clear') : tr('includeAll')}
              </Button>
              {!excluded && any.any.length > 1 && (
                <Button size="sm" variant="link" onClick={remove}>
                  {tr('remove')}
                </Button>
              )}
            </div>
          </div>
          {groups.map(({ key }) => {
            const ids = forGroup(report, key);
            const all = ids.every((id) => selected.includes(id));
            return (
              <fieldset key={key} className="activity-choice">
                <legend>{label(key, true)}</legend>
                <div>
                  {ids.length > 1 && (
                    <Button size="sm" variant="ghost" onClick={() => update(ids)}>
                      {all ? tr('clear') : tr('allInGroup')}
                    </Button>
                  )}
                  {ids.map((id) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(id)}
                        onChange={() => update([id])}
                      />
                      {label(id)}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
        {(missing || conflict) && (
          <p role="status" className="activity-warning">
            {missing ? tr('pickFirst') : tr('conflict')}
          </p>
        )}
      </div>
    </Sheet>
  );
}
