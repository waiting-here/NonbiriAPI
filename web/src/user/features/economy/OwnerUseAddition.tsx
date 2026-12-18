import { DonationActionFeedback } from '@shared/components/DonationActionFeedback';
import { refreshKeyUses, useDonationUses } from '@shared/operations/useDonationUses';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Note } from '@shared/components/ui';
import { ErrorState, LoadingState } from '@shared/components/States';
import { useControlChange } from '@shared/operations/useControlChange';
import {
  addDonationUses,
  checkAddedDonationUses,
  type AddDonationUsesInput,
} from '@shared/operations/donationUses';
import { useEndpointCreateOptions } from '../core/queries';
import { economyKeys } from './queryKeys';
import { readEndpointKey } from '../core/resourceOperation';
import type { DonationKey } from './types';

export function OwnerUseAddition(props: {
  accountId: string;
  donationId: string;
  donationRevision: string;
  donationKey: DonationKey;
  useBatch?: readonly string[] | undefined;
}) {
  const { t } = useTranslation();
  return props.donationKey.endpointId && props.donationKey.endpointKeyId ? (
    <ResubmitKey
      key={JSON.stringify([props.accountId, props.donationId, props.donationKey.id])}
      {...props}
      endpointId={props.donationKey.endpointId}
      keyId={props.donationKey.endpointKeyId}
    />
  ) : (
    <Note>{t('common.connections.useAdditionUnavailable')}</Note>
  );
}

function ResubmitKey({
  accountId,
  donationId,
  donationRevision,
  donationKey,
  useBatch,
  endpointId,
  keyId,
}: {
  accountId: string;
  donationId: string;
  donationRevision: string;
  donationKey: DonationKey;
  useBatch?: readonly string[] | undefined;
  endpointId: string;
  keyId: string;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const options = useEndpointCreateOptions(accountId);
  const services =
    options.data?.native_service_options?.find(
      (row) => row.connector_type === donationKey.source.connectorType,
    )?.native_services ?? [];
  const keyQuery = [...economyKeys.grants(accountId), endpointId, keyId];
  const key = useQuery({
    queryKey: keyQuery,
    queryFn: ({ signal }) => readEndpointKey(endpointId, keyId, signal),
    retry: false,
  });
  const uses = useDonationUses({
    role: 'owner',
    accountId,
    donationId,
    donationKeyId: donationKey.id,
    useBatch,
  });
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: keyQuery }, { throwOnError: true }),
      refreshKeyUses(client, {
        role: 'owner',
        accountId,
        donationId,
        donationKeyId: donationKey.id,
      }),
      client.invalidateQueries({ queryKey: economyKeys.owner(accountId) }, { throwOnError: true }),
    ]);
  };
  const operation = useControlChange({
    role: 'owner',
    write: (input: AddDonationUsesInput, key, context) =>
      addDonationUses(donationId, input, key, context.signal),
    check: (input, key, context) => checkAddedDonationUses(donationId, input, key, context.signal),
    refresh,
    onConflict: refresh,
    refreshOnRejection: true,
  });
  const original = operation.variables?.input;
  const locked =
    operation.isPending ||
    operation.isChecking ||
    operation.unknown ||
    operation.needsRead ||
    Boolean(operation.refreshError);
  const currentUses = uses.data;
  const input =
    key.data && currentUses
      ? ({
          expected_revision: donationRevision,
          donation_key_id: donationKey.id,
          credential_id: key.data.credential_id!,
          credential_version: key.data.credential_version!,
          grant_revision: key.data.grant_revision!,
          items: services.map((service) => ({
            native_service: service,
            expected_revision:
              currentUses.find((row) => row.native_service === service)?.revision ?? null,
          })),
          discovery_source_id: null,
          discovery_source_revision: null,
        } satisfies AddDonationUsesInput)
      : null;
  const error = key.error ?? uses.error ?? options.error;
  return (
    <div className="nb-stack">
      {error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void key.refetch();
            void uses.refetch();
            void options.refetch();
          }}
        />
      ) : null}
      {key.isPending || uses.isPending || options.isPending ? <LoadingState /> : null}
      {!operation.isSuccess && (
        <>
          <p className="nb-small nb-muted">{t('common.connections.useAdditionEffect')}</p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={
              locked ||
              !input ||
              !services.length ||
              Boolean(error) ||
              key.isFetching ||
              uses.isFetching ||
              key.data?.credential_available === false
            }
            onClick={() => input && operation.submit(input)}
          >
            {t('common.connections.submitServices')}
          </button>
        </>
      )}
      <DonationActionFeedback
        operation={operation}
        title={t('common.connections.submitServices')}
        saved={t('common.connections.useAdditionSaved')}
        details={
          <>
            <p>{t('common.connections.retryKey', { id: donationId, key: donationKey.id })}</p>
            <p>
              {t('common.connections.updateRevision', {
                credential: original?.credential_version,
                grant: original?.grant_revision,
              })}
            </p>
            <p>{t('common.connections.useAdditionEffect')}</p>
          </>
        }
      />
    </div>
  );
}
