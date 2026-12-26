import { MODEL_TYPE_PATHS, type ModelType } from '@shared/modelTypes';

// Prefer a break between the route and its final segment, without changing copied text.
export function ModelTypePath({ type, className }: { type: ModelType; className?: string }) {
  const path = MODEL_TYPE_PATHS[type];
  const split = path.lastIndexOf('/') + 1;
  return (
    <code className={className}>
      {path.slice(0, split)}
      <wbr />
      {path.slice(split)}
    </code>
  );
}
