import { modelOriginParams } from './charity/modelNavigation';
import {
  defaultStewardPermissions,
  stewardDonationScope,
  type StewardPermission,
  type StewardPermissions,
} from '@shared/operations/stewardPermissions';
import { StewardPermissionNotice, StewardPermissionText } from './StewardPermissionNotice';
import { DonationActionAccess } from './charity/donationActionAccess';
import {
  BindingNavigation,
  DonationKeyDetailRole,
  useBindingNavigation,
} from './charity/donationKeyNavigation';
import { Card, LoadingState } from '@shared/components/States';
import { Button, Note, Tabs } from '@shared/components/ui';
import { charityKeys, type CharityRole } from '@shared/operations/charity';
import '@shared/operations/operations.css';
import { focusAndReveal, useBatchStepFocus } from '@shared/operations/useDetailNavigation';
import { useSearchState } from '@shared/operations/useSearchState';
import '@shared/styles/charity-management.css';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DonationsPanel } from './charity/CharityDonationsWorkbench';
import { PickerKeyManager, ScopedKeyBrowser } from './charity/CharityKeyOperations';
import { ModelsPanel } from './charity/CharityModels';
import { PriceTemplateManagement } from './charity/PriceTemplateManagement';
import { DraftLeaveScope } from './charity/DraftLeaveScope';
import { oneParam, selectedID } from './charity/managementFields';
import { CharitySourceBrowser } from './CharitySourceBrowser';
import './charity/workflow.css';

const workflowNavigationSubjects = new WeakMap<ReturnType<typeof useQueryClient>, string>();
const sourceNavigationParams = [
  'source_key',
  'source_scope',
  'source_q',
  'source_key_q',
  'source_handling',
  'source_idle',
  'source_key_state',
  'sources_page',
  'sources_page_size',
  'source_keys_page',
  'source_keys_page_size',
] as const;
const workflowSearchParameters = [
  'binding_use',
  'binding_service',
  'charity_section',
  'price_template',
  'pending_review_q',
  'pending_reviews_page',
  'pending_reviews_page_size',
  'template_q',
  'template_state',
  'templates_page',
  'templates_page_size',
  'donation_id',
  'donation_key',
  'donation_from',
  'donation_status',
  'donation_sort',
  'donor_user_id',
  'donor_discord_id',
  'donations_page',
  'donations_page_size',
  'donation_keys_page',
  'donation_keys_page_size',
  'handling',
  'q',
  'charity_model',
  'managed_donation',
  'managed_key',
  'model_q',
  'model_enabled',
  'models_page',
  'models_page_size',
  ...modelOriginParams,
  'model_workspace',
  'model_tab',
  'binding_donation',
  'binding_key',
  'binding_target',
  ...sourceNavigationParams,
] as const;

export function CharityManagement(props: {
  frame: CharityRole;
  accountId?: string;
  onCapabilityLoss?: () => void;
  trainee?: boolean;
  actorLevel?: 5 | 6;
  permissions?: StewardPermissions;
}) {
  const client = useQueryClient();
  const [params, setParams] = useSearchState();
  const subject = props.accountId
    ? `${props.frame}:${props.accountId}:${props.actorLevel ?? (props.trainee ? 5 : 6)}:`
    : '';
  const identity = subject ? `${subject}${props.permissions?.revision ?? '0'}` : '';
  const [navigation, setNavigation] = useState(() => ({
    identity: workflowNavigationSubjects.get(client) ?? identity,
    permissionsChanged: false,
  }));
  const identityChanged = Boolean(
    identity && navigation.identity && navigation.identity !== identity,
  );
  const hasSelection = workflowSearchParameters.some((name) => params.has(name));
  const needsCleanup = identityChanged && hasSelection;
  if (identity && navigation.identity !== identity && !needsCleanup) {
    setNavigation({
      identity,
      permissionsChanged: props.frame === 'steward' && navigation.identity.startsWith(subject),
    });
  } else if (navigation.permissionsChanged && hasSelection) {
    setNavigation({ ...navigation, permissionsChanged: false });
  }
  useEffect(() => {
    if (!identity) return;
    if (needsCleanup) {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const name of workflowSearchParameters) next.delete(name);
          return next;
        },
        { replace: true },
      );
      return;
    }
    workflowNavigationSubjects.set(client, identity);
  }, [client, identity, needsCleanup, setParams]);
  if (!props.accountId || identityChanged) return <LoadingState />;
  return (
    <CharityManagementAccount
      key={identity}
      {...props}
      accountId={props.accountId}
      permissionsChanged={navigation.permissionsChanged}
    />
  );
}

function UpdatedPermissionsNotice({ sourceDenied = false }: { sourceDenied?: boolean }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const trackStep = useBatchStepFocus();
  useLayoutEffect(() => {
    const target = ref.current;
    if (!target) return;
    const doc = target.ownerDocument;
    const view = doc.defaultView;
    const active = doc.activeElement;
    // The page focuses the model detail on entry, even if an optional source
    // request is still loading. Never take focus away from an actual control.
    const onDetail =
      sourceDenied &&
      active?.matches('.nb-detail-target[tabindex="-1"]') &&
      active.closest('.charity-management') === target.closest('.charity-management');
    if (!view || (!active?.contains(target) && !onDetail)) return;
    // After a long editor disappears, the browser may stay at the end of the
    // queue. Leave the current position alone if the explanation already fits.
    const rect = target.getBoundingClientRect();
    const header = parseFloat(view.getComputedStyle(target).scrollMarginBlockStart) || 0;
    if (rect.top < header || rect.bottom > view.innerHeight) focusAndReveal(target);
  }, [sourceDenied]);
  return (
    <div className="steward-permission-update" ref={ref} tabIndex={-1} onFocus={trackStep}>
      {sourceDenied ? (
        <Note tone="warn">
          <strong>{t('common.operations.charity.sourceGroups')}</strong>
          <StewardPermissionText permission="donations.manage_keys" />
        </Note>
      ) : (
        <Note>
          <span className="steward-permission-message">{t('management.permissions.reopen')}</span>
        </Note>
      )}
    </div>
  );
}

function CharityManagementAccount({
  permissionsChanged,
  frame,
  accountId,
  onCapabilityLoss,
  trainee = false,
  actorLevel = trainee ? 5 : 6,
  permissions,
}: {
  frame: CharityRole;
  accountId: string;
  permissionsChanged: boolean;
  onCapabilityLoss?: () => void;
  trainee?: boolean;
  actorLevel?: 5 | 6;
  permissions?: StewardPermissions;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const bindingNavigation = useBindingNavigation(params);
  const rawSection = oneParam(params, 'charity_section');
  const client = useQueryClient();
  const [sourceDenied, setSourceDenied] = useState(false);
  const onSourceDenied = useCallback(() => setSourceDenied(true), []);
  useEffect(() => {
    if (!sourceDenied) return;
    // The model picker and source browser can both fail during the same render.
    // Retire their cached data together and recheck this account only once.
    for (const area of ['source-browser', 'binding-picker', 'scoped-key', 'picker-key'])
      client.removeQueries({ queryKey: [...charityKeys.root('steward'), area, accountId] });
    void client.invalidateQueries({ queryKey: ['user', 'session'], exact: true });
  }, [accountId, client, sourceDenied]);
  useEffect(() => {
    if (!sourceDenied || !sourceNavigationParams.some((name) => params.has(name))) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const name of sourceNavigationParams) next.delete(name);
        return next;
      },
      { replace: true },
    );
  }, [params, setParams, sourceDenied]);
  const has = (key: StewardPermission) =>
    frame === 'admin' ||
    actorLevel === 6 ||
    (permissions ?? defaultStewardPermissions(actorLevel)).permissions[key];
  const donationScope =
    frame === 'admin'
      ? 'full'
      : stewardDonationScope({
          effective_level: actorLevel,
          ...(permissions ? { steward_permissions: permissions } : {}),
        });
  const donationsAllowed = donationScope !== 'none';
  const manageKeys = !sourceDenied && donationsAllowed && has('donations.manage_keys');
  const review = donationsAllowed && has('donations.review');
  const handle = donationsAllowed && has('donations.handle');
  const discover = donationsAllowed && has('donations.discover');
  const quotas = donationsAllowed && has('donations.recurring');
  const canOpenDonation = review || manageKeys || handle || discover || quotas;
  const modelAccess = {
    canManageBindings: has('charity.manage'),
    canEditSettings: has('charity.model_settings'),
    canEditPricing: has('charity.pricing'),
    canEditAffinity: has('charity.affinity'),
    canEditAdaptation: has('charity.request_adaptation'),
  };
  const readModels =
    has('charity.read') || modelAccess.canEditAffinity || modelAccess.canEditAdaptation;
  const allowed = {
    donations: canOpenDonation,
    models: readModels || has('charity.create'),
    sources: manageKeys,
    templates: has('charity.price_templates.manage'),
  };
  const firstAvailable = (['donations', 'models', 'sources', 'templates'] as const).find(
    (name) => allowed[name],
  );
  const section =
    rawSection === 'donations' ||
    rawSection === 'models' ||
    rawSection === 'sources' ||
    rawSection === 'templates'
      ? rawSection
      : (firstAvailable ?? 'donations');
  const sectionAllowed = allowed[section];
  const setSection = (nextSection: 'donations' | 'models' | 'sources' | 'templates') =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('charity_section', nextSection);
      return next;
    });
  const [modelsVisited, setModelsVisited] = useState(section === 'models');
  if (section === 'models' && !modelsVisited) setModelsVisited(true);
  const keepModelDraft =
    has('charity.price_templates.manage') && section === 'templates' && modelsVisited;
  const [capabilityLost, setCapabilityLost] = useState(false);
  const clearCapability = useCallback(() => {
    setCapabilityLost(true);
    onCapabilityLoss?.();
  }, [onCapabilityLoss]);
  if (capabilityLost)
    return (
      <Card>
        <p className="field-error" role="alert">
          {t('common.operations.charity.accessLost')}
        </p>
      </Card>
    );
  const workspaceContent = (
    <DraftLeaveScope>
      <div className="nb-stack charity-management">
        {sourceDenied && (section === 'models' || section === 'sources') ? (
          <UpdatedPermissionsNotice sourceDenied />
        ) : permissionsChanged ? (
          <UpdatedPermissionsNotice />
        ) : null}
        <Tabs
          className="nb-tabs nb-tabs--wrap nb-tabs--workspace"
          label={t('common.operations.charity.sectionsLabel')}
          value={section}
          onChange={setSection}
          tabs={(
            [
              {
                value: 'donations',
                label: t(
                  frame === 'admin'
                    ? 'admin.charity.donationsTitle'
                    : 'user.steward.donationsTitle',
                ),
                id: 'charity-tab-donations',
                panelId: 'charity-panel',
              },
              {
                value: 'models',
                label: t(
                  frame === 'admin' ? 'admin.charity.modelsTitle' : 'user.steward.modelsTitle',
                ),
                id: 'charity-tab-models',
                panelId: 'charity-panel',
              },
              {
                value: 'sources',
                label: t('common.operations.charity.sourceGroups'),
                id: 'charity-tab-sources',
                panelId: 'charity-panel',
              },
              {
                value: 'templates',
                label: t('common.workflow.templates'),
                id: 'charity-tab-templates',
                panelId: 'charity-panel',
              },
            ] as const
          ).filter((tab) => allowed[tab.value] || tab.value === section)}
        />
        <div id="charity-panel" role="tabpanel" aria-labelledby={`charity-tab-${section}`}>
          {!sectionAllowed && !(sourceDenied && section === 'sources') ? (
            <StewardPermissionNotice />
          ) : null}
          <div hidden={section !== 'donations'}>
            {canOpenDonation &&
            (section === 'donations' ||
              (section === 'models' &&
                !!selectedID(params, 'binding_donation') &&
                !!selectedID(params, 'binding_key'))) ? (
              <DonationsPanel
                role={frame}
                accountId={accountId}
                onCapabilityLoss={clearCapability}
              />
            ) : null}
          </div>
          <div hidden={section !== 'models'}>
            {(sectionAllowed && section === 'models') || keepModelDraft ? (
              <ModelsPanel
                renderKeyManager={(props) => (
                  <PickerKeyManager
                    key={`${props.modelID}:${props.donationID}:${props.keyID}`}
                    {...props}
                    role={frame}
                    accountId={accountId}
                    onCapabilityLoss={clearCapability}
                  />
                )}
                renderScopedKeys={(props) =>
                  has('charity.read') && allowed.sources ? (
                    <ScopedKeyBrowser key={props.modelID} {...props} />
                  ) : null
                }
                role={frame}
                accountId={accountId}
                canRead={readModels}
                {...modelAccess}
                canCreate={has('charity.create')}
                canDelete={has('charity.delete')}
                canSetNonMainstream={has('charity.non_mainstream')}
                canReadAdaptation={modelAccess.canEditSettings || modelAccess.canEditAdaptation}
                canManageTemplates={has('charity.price_templates.manage')}
                onCapabilityLoss={clearCapability}
              />
            ) : null}
          </div>
          {section === 'templates' && sectionAllowed ? (
            <PriceTemplateManagement
              role={frame}
              accountId={accountId}
              onCapabilityLoss={clearCapability}
            />
          ) : null}
          {sectionAllowed && section === 'sources' && donationScope === 'standard' ? (
            <Note
              action={
                <Button onClick={() => setSection('models')}>
                  {t('user.steward.modelsTitle')}
                </Button>
              }
            >
              {t('management.permissions.sourceScope')}
            </Note>
          ) : sectionAllowed && section === 'sources' ? (
            <CharitySourceBrowser
              role={frame}
              accountId={accountId}
              enabled
              onCapabilityLoss={clearCapability}
              onOpenDonation={(donationId, keyId) =>
                setParams((current) => {
                  const next = new URLSearchParams(current);
                  next.set('charity_section', 'donations');
                  next.set('donation_id', donationId);
                  next.set('donation_from', 'sources');
                  for (const name of [
                    'donation_key',
                    'donation_keys_page',
                    'donation_keys_page_size',
                  ])
                    next.delete(name);
                  if (keyId) next.set('donation_key', keyId);
                  return next;
                })
              }
            />
          ) : null}
        </div>
      </div>
    </DraftLeaveScope>
  );
  return (
    <DonationKeyDetailRole.Provider value={canOpenDonation ? frame : null}>
      <DonationActionAccess.Provider
        value={{
          review,
          forceReject: review && has('donations.force_reject'),
          handle,
          discover,
          manageKeys,
          hasDonationScope: donationsAllowed,
          readLogs: has('logs.read'),
          readModels,
          editModels: Object.values(modelAccess).some(Boolean),
          manageBindings: modelAccess.canManageBindings,
          createModels: has('charity.create'),
          onSourceDenied,
          quotas,
        }}
      >
        <BindingNavigation.Provider value={bindingNavigation}>
          {workspaceContent}
        </BindingNavigation.Provider>
      </DonationActionAccess.Provider>
    </DonationKeyDetailRole.Provider>
  );
}
