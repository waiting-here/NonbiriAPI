import { useCallback, useState } from 'react';

// Keep drafts and unsettled saves mounted when the operator changes.
// Release clean editors immediately, including any personal memory text.
export function useRetainedEditors(current: string) {
  const [retained, setRetained] = useState<string[]>([]);
  const retainEditor = useCallback(
    (id: string, keep: boolean) =>
      setRetained((previous) => {
        if (keep) return previous.includes(id) ? previous : [...previous, id];
        return previous.includes(id) ? previous.filter((value) => value !== id) : previous;
      }),
    [],
  );
  return {
    editors: [...new Set([current, ...retained])].filter(Boolean),
    retainEditor,
  };
}
