import { copyText } from '@shared/utils/clipboard';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type CopySource = string | (() => string);

// A lazy source must stay stable until the text it represents changes.
export function useCopyFeedback(value: CopySource, scope: unknown = value) {
  const attempt = useRef(0);
  const [result, setResult] = useState<{ scope: unknown; ok: boolean }>();
  if (result && !Object.is(result.scope, scope)) setResult(undefined);
  useLayoutEffect(
    () => () => {
      attempt.current++;
    },
    [scope],
  );
  useEffect(() => {
    if (!result?.ok) return;
    const timer = window.setTimeout(() => setResult(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);

  async function copy() {
    const id = ++attempt.current;
    const isCurrent = () => attempt.current === id;
    setResult((last) => (last?.ok ? undefined : last));
    const ok = await copyText(typeof value === 'string' ? value : value(), { isCurrent });
    if (!isCurrent()) return false;
    setResult({ scope, ok });
    return ok;
  }
  return { copy, copied: result?.ok === true, failed: result?.ok === false };
}
