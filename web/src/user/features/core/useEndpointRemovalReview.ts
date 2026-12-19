import { useEffect, useState } from 'react';
import { getEndpointDeletionReview } from './api';
import type { Endpoint, EndpointDeletionReview } from './types';
import { useRemovalReview } from './useRemovalReview';

type Target = Pick<Endpoint, 'id' | 'revision' | 'note' | 'base_url' | 'key_count'>;
type Preview =
  { target: Target; data: EndpointDeletionReview } | { target: Target; error: unknown };

// Fetch the impact only when a review starts. Neither a late answer for an
// earlier dialog nor a background refresh can change the scope to submit.
export function useEndpointRemovalReview(endpoint: Endpoint | undefined) {
  const review = useRemovalReview<Target>();
  const target = review.target;
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    void getEndpointDeletionReview(target.id, signal).then(
      (data) => {
        if (!signal.aborted) setPreview({ target, data });
      },
      (error: unknown) => {
        if (!signal.aborted) setPreview({ target, error });
      },
    );
    return () => controller.abort();
  }, [target]);
  const current = preview?.target === target ? preview : undefined;
  const data = current && 'data' in current ? current.data : undefined;
  return {
    ...review,
    begin: () => {
      if (!endpoint) return;
      const { id, revision, note, base_url, key_count } = endpoint;
      setPreview(undefined);
      review.begin({ id, revision, note, base_url, key_count });
    },
    data,
    error: current && 'error' in current ? current.error : undefined,
    changed:
      review.changed ||
      Boolean(
        target &&
        (endpoint?.id !== target.id ||
          endpoint.revision !== target.revision ||
          (data &&
            (data.revision !== target.revision ||
              (endpoint.key_count !== target.key_count && endpoint.key_count !== data.key_count)))),
      ),
  };
}
