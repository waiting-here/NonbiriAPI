import { useFatFishText } from './copy';
import { Button, Field, Fields, FormActions, WrappingSelect } from '@shared/components/ui';
import type { Condition, NodeRecord } from './api';

type Kind = 'none' | 'all' | 'any' | 'passed' | 'stars' | 'passed_count' | 'total_stars';
const kinds: Kind[] = ['none', 'all', 'any', 'passed', 'stars', 'passed_count', 'total_stars'];
function conditionKind(value: Condition): Kind {
  const key = Object.keys(value)[0];
  return kinds.includes(key as Kind) ? (key as Kind) : 'none';
}
function create(kind: Kind, nodes: NodeRecord[]): Condition {
  switch (kind) {
    case 'none':
      return {};
    case 'all':
      return { all: [{}] };
    case 'any':
      return { any: [{}] };
    case 'passed':
      return { passed: nodes[0]?.id ?? '' };
    case 'stars':
      return { stars: { node: nodes[0]?.id ?? '', min: 1 } };
    case 'passed_count':
      return { passed_count: 1 };
    case 'total_stars':
      return { total_stars: 1 };
  }
}
export function ConditionEditor({
  value,
  nodes,
  currentID,
  onChange,
  depth = 1,
}: {
  value: Condition;
  nodes: NodeRecord[];
  currentID?: string;
  onChange(value: Condition): void;
  depth?: number;
}) {
  const text = useFatFishText(),
    kind = conditionKind(value);
  const choices = nodes;
  const current = nodes.findIndex((n) => n.id === currentID);
  const recommended =
    current > 0 ? nodes[current - 1] : current === 0 ? (nodes[1] ?? nodes[0]) : nodes.at(-1);
  const tooHigh =
    ('passed_count' in value && value.passed_count > nodes.length) ||
    ('total_stars' in value && value.total_stars > nodes.length * 3);
  const nodeOptions = (selected: string) => {
    const options = choices.map((node, index) => ({
      value: node.id,
      label: index + 1 + '. ' + node.title + (node.id === currentID ? text('this_node') : ''),
    }));
    // Node details and the period directory may refresh at different times.
    if (options.some((option) => option.value === selected)) return options;
    return [{ value: selected, label: text('unknown_node'), disabled: true }, ...options];
  };
  return (
    <div className="fatfish-condition">
      <Fields>
        <Field label={text('condition')}>
          {(props) => (
            <WrappingSelect
              {...props}
              value={kind}
              onChange={(event) =>
                onChange(create(event.target.value as Kind, recommended ? [recommended] : []))
              }
              options={[
                { value: 'none', label: text('always') },
                { value: 'all', label: text('all_of'), disabled: depth >= 8 },
                { value: 'any', label: text('any_of'), disabled: depth >= 8 },
                { value: 'passed', label: text('passed_node'), disabled: !choices.length },
                { value: 'stars', label: text('node_stars'), disabled: !choices.length },
                { value: 'passed_count', label: text('passed_count') },
                { value: 'total_stars', label: text('total_stars') },
              ]}
            />
          )}
        </Field>
        {'all' in value || 'any' in value ? (
          <div className="fatfish-condition-children">
            {(kind === 'all'
              ? (value as { all: Condition[] }).all
              : (value as { any: Condition[] }).any
            ).map((child, index, children) => (
              <div key={index}>
                <ConditionEditor
                  value={child}
                  nodes={nodes}
                  currentID={currentID}
                  depth={depth + 1}
                  onChange={(next) => {
                    const changed = [...children];
                    changed[index] = next;
                    onChange(kind === 'all' ? { all: changed } : { any: changed });
                  }}
                />
                <FormActions>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={children.length <= 1}
                    onClick={() =>
                      onChange(
                        kind === 'all'
                          ? { all: children.filter((_, childIndex) => childIndex !== index) }
                          : { any: children.filter((_, childIndex) => childIndex !== index) },
                      )
                    }
                  >
                    {text('remove_child')}
                  </Button>
                </FormActions>
              </div>
            ))}
            <FormActions>
              <Button
                variant="secondary"
                size="sm"
                disabled={depth >= 8}
                onClick={() =>
                  onChange(
                    kind === 'all'
                      ? { all: [...(value as { all: Condition[] }).all, {}] }
                      : { any: [...(value as { any: Condition[] }).any, {}] },
                  )
                }
              >
                {text('add_child')}
              </Button>
            </FormActions>
          </div>
        ) : null}
        {'passed' in value ? (
          <Field label={text('node')}>
            {(props) => (
              <WrappingSelect
                {...props}
                value={value.passed}
                onChange={(event) => onChange({ passed: event.target.value })}
                options={nodeOptions(value.passed)}
              />
            )}
          </Field>
        ) : null}
        {'stars' in value ? (
          <>
            <Field label={text('node')}>
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={value.stars.node}
                  onChange={(event) =>
                    onChange({ stars: { ...value.stars, node: event.target.value } })
                  }
                  options={nodeOptions(value.stars.node)}
                />
              )}
            </Field>
            <Field size="short" label={text('minimum_stars')}>
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={1}
                  max={3}
                  value={Number.isFinite(value.stars.min) ? value.stars.min : ''}
                  onChange={(event) =>
                    onChange({ stars: { ...value.stars, min: event.target.valueAsNumber } })
                  }
                />
              )}
            </Field>
          </>
        ) : null}
        {'passed_count' in value ? (
          <Field size="short" label={text('minimum_passed_count')}>
            {(props) => (
              <input
                {...props}
                type="number"
                min={0}
                max={128}
                value={Number.isFinite(value.passed_count) ? value.passed_count : ''}
                onChange={(event) => onChange({ passed_count: event.target.valueAsNumber })}
              />
            )}
          </Field>
        ) : null}
        {'total_stars' in value ? (
          <Field size="short" label={text('minimum_total_stars')}>
            {(props) => (
              <input
                {...props}
                type="number"
                min={0}
                max={384}
                value={Number.isFinite(value.total_stars) ? value.total_stars : ''}
                onChange={(event) => onChange({ total_stars: event.target.valueAsNumber })}
              />
            )}
          </Field>
        ) : null}
      </Fields>
      {'any' in value && value.any.some((child) => !Object.keys(child).length) ? (
        <p className="nb-small">{text('cond_trivial')}</p>
      ) : null}
      {tooHigh ? <p className="nb-small">{text('cond_excess')}</p> : null}
    </div>
  );
}
