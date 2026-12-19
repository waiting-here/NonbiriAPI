import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@shared/components/ui/Button';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useWhaleText } from '../copy';
import type { Recover, RecoveryChoice, RecoveryState } from '../api';

// Keep the original caller waiting, so a confirmed result follows the same
// path as an uninterrupted purchase, exchange, adoption or visit.
export function useHavenRecovery() {
  const t = useWhaleText();
  const [question, setQuestion] = useState<
    | (RecoveryState & {
        summary?: ReactNode;
        waiting: boolean;
        checks: number;
      })
    | null
  >(null);
  const answer = useRef<((choice: RecoveryChoice) => void) | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      answer.current?.('leave');
      answer.current = null;
    };
  }, []);

  function ask(summary?: ReactNode): Recover {
    return (state) =>
      new Promise((resolve) => {
        if (!mounted.current) return resolve('leave');
        answer.current = resolve;
        setQuestion((previous) => ({
          ...state,
          summary,
          waiting: false,
          checks: (previous?.checks ?? 0) + 1,
        }));
      });
  }

  function choose(choice: RecoveryChoice) {
    const resolve = answer.current;
    if (!resolve || !question) return;
    answer.current = null;
    setQuestion({ ...question, waiting: true });
    resolve(choice);
  }

  const dialog = question && (
    <ConfirmDialog
      open
      busy={question.waiting}
      title={t('还没收到操作结果', 'No confirmation yet')}
      description={question.summary}
      cancelLabel={t('先看进度', 'View progress')}
      confirmLabel={t('只查结果', 'Check result only')}
      onCancel={() => choose('leave')}
      onConfirm={() => choose('check')}
    >
      <p role="alert">
        {!question.canRetry
          ? t(
              '已过可重试时间，请核对进度和积分明细。',
              'The retry window has closed. Check your progress and credit history.',
            )
          : question.status === 'missing'
            ? t(
                '暂时没查到结果，可能还在处理。',
                'No receipt yet. Your action may still be in progress.',
              )
            : t(
                '暂时查不到结果，操作可能已完成。',
                'We couldn’t check the result. Your action may have gone through.',
              )}
        {question.checks > 1 &&
          t(`已查 ${question.checks} 次。`, ` Checked ${question.checks} times.`)}
      </p>
      {question.canRetry && (
        <>
          <p>
            {t(
              '重试时，已完成的只取回结果，没送达的会按原样提交。',
              'Retry sends the same request. If it went through, you’ll just get the result back.',
            )}
          </p>
          <Button
            variant="secondary"
            type="button"
            disabled={question.waiting}
            onClick={() => choose('retry')}
          >
            {t('重试原操作', 'Retry original action')}
          </Button>
        </>
      )}
    </ConfirmDialog>
  );
  return { ask, dialog, close: () => setQuestion(null) };
}
