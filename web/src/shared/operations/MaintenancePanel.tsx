import { FormActions } from '@shared/components/ui/Fields';
import { Fold } from '@shared/components/ui/Fold';
import { Field } from '@shared/components/ui/Field';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ErrorState, LoadingState } from '@shared/components/States';
import { Panel, PanelBody, PanelHead, StatusBadge } from '@shared/components/ui';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import {
  disableAdminMaintenance,
  enableMaintenance,
  getMaintenanceState,
  maintenanceKeys,
  type MaintenanceAction,
  type MaintenanceRole,
  type MaintenanceState,
} from './maintenance';
import { useRetainedOperation } from './useRetainedOperation';

const REASON_MAX_BYTES = 4_096;

function validReason(value: string): boolean {
  return value.trim().length > 0 && new TextEncoder().encode(value).byteLength <= REASON_MAX_BYTES;
}

export function MaintenancePanel({
  role,
  canEnable = role === 'admin',
  onAuthorityLoss,
}: {
  role: MaintenanceRole;
  canEnable?: boolean;
  onAuthorityLoss?: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const state = useQuery({
    queryKey: maintenanceKeys.state(role),
    queryFn: () => getMaintenanceState(role),
    retry: false,
  });
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState<MaintenanceAction | null>(null);
  const transition = useRetainedOperation<
    {
      action: MaintenanceAction;
      expectedRevision: string;
      reason: string;
    },
    MaintenanceState
  >(
    async (input, key, context) => {
      const result = await (input.action === 'enable'
        ? enableMaintenance(role, input.expectedRevision, input.reason, key)
        : disableAdminMaintenance(input.expectedRevision, input.reason, key));
      context.commit(() => {
        client.setQueryData(maintenanceKeys.state(role), result);
        void client.invalidateQueries({ queryKey: ['public-config'] });
        setConfirmation(null);
        setReason('');
      });
      return result;
    },
    async (input, error, context) => {
      if (!error) return;
      const refreshed = await state.refetch();
      const reached =
        input.action === 'enable'
          ? refreshed.data?.enabled === true
          : refreshed.data?.enabled === false;
      if (reached) {
        context.commit(() => {
          setConfirmation(null);
          setReason('');
        });
      }
      return refreshed;
    },
    maintenanceKeys.root(role),
  );

  useEffect(() => {
    const error = state.error ?? transition.error;
    if (error && (isUnauthorized(error) || isForbidden(error))) onAuthorityLoss?.();
  }, [onAuthorityLoss, state.error, transition.error]);

  if (state.isPending && !state.data)
    return (
      <Panel tone="danger">
        <PanelBody>
          <LoadingState />
        </PanelBody>
      </Panel>
    );
  if (state.error && !state.data)
    return (
      <Panel tone="danger">
        <PanelBody>
          <ErrorState error={state.error} onRetry={() => void state.refetch()} />
        </PanelBody>
      </Panel>
    );

  const authority = state.data;
  const mayAct = Boolean(authority && (role === 'admin' || (canEnable && !authority.enabled)));
  const action: MaintenanceAction = authority?.enabled ? 'disable' : 'enable';
  const reasonOK = validReason(reason);
  const title =
    role === 'steward'
      ? t('common.operations.maintenance.stewardTitle')
      : t('common.operations.maintenance.adminTitle');
  const actionLabel =
    action === 'enable'
      ? t('common.operations.maintenance.enableAction')
      : t('common.operations.maintenance.disableAction');
  const description =
    action === 'enable'
      ? t('common.operations.maintenance.enableDescription')
      : t('common.operations.maintenance.disableDescription');

  return (
    <Panel tone="danger">
      <PanelHead
        title={title}
        description={
          mayAct
            ? description
            : role === 'steward' && !authority?.enabled
              ? t('common.operations.maintenance.viewOnly')
              : undefined
        }
        actions={
          authority ? (
            <StatusBadge tone={authority.enabled ? 'warn' : 'neutral'}>
              {authority.enabled
                ? t('common.operations.maintenance.enabledStatus')
                : t('common.operations.maintenance.disabledStatus')}
            </StatusBadge>
          ) : undefined
        }
      />
      <PanelBody>
        {authority ? (
          <Fold plain title={t('common.operations.management.details')}>
            <p className="nb-muted">
              {t('common.operations.maintenance.authorityRevision', {
                revision: authority.revision,
              })}
            </p>
          </Fold>
        ) : null}
        {role === 'steward' && authority?.enabled ? (
          <p>{t('common.operations.maintenance.stewardCannotDisable')}</p>
        ) : null}
        {state.error && state.data ? (
          <ErrorState error={state.error} onRetry={() => void state.refetch()} />
        ) : null}
        {transition.error ? <ErrorState error={transition.error} /> : null}
        {mayAct ? (
          <>
            <Field
              label={t('common.operations.maintenance.reasonLabel')}
              size="long"
              help={t('common.operations.maintenance.reasonHelp')}
            >
              {(field) => (
                <textarea
                  {...field}
                  rows={4}
                  value={reason}
                  onChange={(event) => {
                    if (transition.isSuccess) transition.reset();
                    setReason(event.target.value);
                  }}
                />
              )}
            </Field>
            {!reasonOK && reason.length > 0 ? (
              <p className="field-error" role="alert">
                {t('common.operations.maintenance.reasonInvalid')}
              </p>
            ) : null}
            <FormActions>
              <button
                className="nb-btn nb-btn--danger"
                type="button"
                disabled={!reasonOK || transition.isPending}
                onClick={() => {
                  transition.reset();
                  setConfirmation(action);
                }}
              >
                {actionLabel}
              </button>
            </FormActions>
          </>
        ) : null}
        <ConfirmDialog
          open={mayAct && confirmation === action}
          title={
            confirmation === 'enable'
              ? t('common.operations.maintenance.enableConfirmTitle')
              : t('common.operations.maintenance.disableConfirmTitle')
          }
          description={description}
          confirmLabel={
            confirmation === 'enable'
              ? t('common.operations.maintenance.enableAction')
              : t('common.operations.maintenance.disableAction')
          }
          busy={transition.isPending}
          danger
          onCancel={() => {
            if (!transition.isPending) setConfirmation(null);
          }}
          onConfirm={() => {
            if (
              !authority ||
              !mayAct ||
              !confirmation ||
              confirmation !== action ||
              !reasonOK ||
              (confirmation === 'disable' && role !== 'admin')
            )
              return;
            transition.mutate({
              action: confirmation,
              expectedRevision: authority.revision,
              reason,
            });
          }}
        />
      </PanelBody>
    </Panel>
  );
}
