import { useEffect, useState } from 'react';
import { connectionAPI } from './connections/api';
import type { Credential } from './connections/types';
import type { Endpoint, EndpointKey } from './types';
import { useRemovalReview } from './useRemovalReview';

export type KeyReview = {
  kind: 'delete' | 'purge';
  credentialId: string;
  keyRevision: string;
  grantRevision: string;
  credentialVersion: string;
  available: boolean;
  label: string;
  endpoint: string;
  service: string;
  display: string;
};

type Preview = { target: KeyReview; value: Credential } | { target: KeyReview; error: unknown };

export function useKeyRemovalReview(endpoint: Endpoint, key: EndpointKey) {
  const review = useRemovalReview<KeyReview>();
  const target = review.target;
  const purge = target?.kind === 'purge' ? target : undefined;
  const [preview, setPreview] = useState<Preview>();
  // The credential and its grant have independent revisions. Resolve the
  // credential before confirmation and keep it fixed until a new review.
  useEffect(() => {
    if (!purge) return;
    const controller = new AbortController();
    const { signal } = controller;
    void connectionAPI.credential(purge.credentialId, signal).then(
      (value) => {
        if (!signal.aborted) setPreview({ target: purge, value });
      },
      (error: unknown) => {
        if (!signal.aborted) setPreview({ target: purge, error });
      },
    );
    return () => controller.abort();
  }, [purge]);
  const reading = preview && preview.target === purge ? preview : undefined;
  const credential = reading && 'value' in reading ? reading.value : undefined;
  return {
    ...review,
    begin: (kind: KeyReview['kind'], label: string, display: string) => {
      setPreview(undefined);
      review.begin({
        kind,
        credentialId: key.credential_id,
        keyRevision: key.revision,
        grantRevision: key.grant_revision,
        credentialVersion: key.credential_version,
        available: key.credential_available !== false,
        label,
        endpoint: endpoint.note || endpoint.base_url,
        service: endpoint.connection_name,
        display,
      });
    },
    close: (keep = false) => {
      if (!keep) setPreview(undefined);
      review.close(keep);
    },
    changed:
      review.changed ||
      Boolean(
        target &&
        (key.credential_id !== target.credentialId ||
          key.revision !== target.keyRevision ||
          key.grant_revision !== target.grantRevision ||
          key.credential_version !== target.credentialVersion ||
          (key.credential_available !== false) !== target.available ||
          (credential &&
            (credential.id !== target.credentialId ||
              credential.credential_version !== target.credentialVersion))),
      ),
    loading: Boolean(purge && !reading),
    error: reading && 'error' in reading ? reading.error : undefined,
    credential,
  };
}
