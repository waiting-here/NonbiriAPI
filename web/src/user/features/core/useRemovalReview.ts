import { useState } from 'react';

// A background refresh may replace the row while its dialog is open.
// Retain only the reviewed data when an interrupted action is dismissed.
export function useRemovalReview<T>() {
  const [review, setReview] = useState<{ target: T; open: boolean; changed?: true }>();
  return {
    target: review?.target,
    open: Boolean(review?.open),
    changed: Boolean(review?.changed),
    begin: (target: T) => setReview({ target, open: true }),
    markChanged: () => setReview((previous) => previous && { ...previous, changed: true }),
    reopen: () => setReview((previous) => previous && { ...previous, open: true }),
    close: (retain = false) =>
      setReview((previous) => (retain && previous ? { ...previous, open: false } : undefined)),
  };
}
