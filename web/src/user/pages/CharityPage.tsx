import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import { useSearchState } from '@shared/operations/useSearchState';
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Tabs } from '@shared/components/ui';
import { isNotFoundError } from '@shared/query/http';
import { usePublicConfig } from '@shared/query/publicConfig';
import { listReturnPath } from '@shared/operations/listReturn';
import { UserPageGate } from '../components/UserPageGate';
import { useUserSession } from '../data';
import { Leaderboard } from '../games/ranking/Leaderboard';
import { CharityCatalogPanel } from '../features/economy/CharityCatalogPanel';
import {
  CharitySafetyNotice,
  DonationCard,
  DonationComposer,
  DonationIntakePanel,
} from '../features/economy/CharityPanels';
import { OwnerDonationKeys, OwnerDonationsPanel } from '../features/economy/OwnerDonationsPanel';
import { useDonationIntake, useDonation } from '../features/economy/queries';
import { CreditAmount } from '../features/economy/ExactValue';
import '../features/economy/economy.css';
import './CharityPage.css';

function validDonationID(value: string): boolean {
  if (!/^[1-9][0-9]{0,18}$/.test(value)) return false;
  return BigInt(value) <= 9_223_372_036_854_775_807n;
}

function DonationDetailContent({ donationID }: { donationID: string }) {
  const { t } = useTranslation();
  const session = useUserSession();
  const accountID = session.data?.user.id;
  const location = useLocation();
  const listReturn = listReturnPath(location.state, '/charity');
  const returnTo = listReturn === '/charity' ? '/charity?tab=donations' : listReturn;
  const valid = validDonationID(donationID);
  const donation = useDonation(valid ? donationID : undefined, valid);
  return (
    <div className="page page--detail economy-page economy-charity-page">
      <PageHeader
        title={t('user.charity.donationDetailTitle')}
        description={t('user.charity.donationDetailDescription')}
        back={<Link to={returnTo}>{t('user.charity.backToDonations')}</Link>}
      />
      {!valid ? (
        <EmptyState
          title={t('user.charity.donationNotFound')}
          body={t('user.charity.donationNotFoundBody')}
          action={
            <Link className="nb-btn nb-btn--secondary" to={returnTo}>
              {t('user.charity.backToDonations')}
            </Link>
          }
        />
      ) : donation.isPending ? (
        <LoadingState />
      ) : donation.error && isNotFoundError(donation.error) ? (
        <EmptyState
          title={t('user.charity.donationNotFound')}
          body={t('user.charity.donationNotFoundBody')}
          action={
            <Link className="nb-btn nb-btn--secondary" to={returnTo}>
              {t('user.charity.backToDonations')}
            </Link>
          }
        />
      ) : donation.error ? (
        <ErrorState error={donation.error} onRetry={() => void donation.refetch()} />
      ) : (
        <>
          <CharitySafetyNotice />
          <DonationCard
            key={accountID}
            donation={donation.data}
            accountID={accountID}
            showDetailLink={false}
            disabled={donation.isFetching}
            keysContent={
              accountID ? (
                <OwnerDonationKeys
                  key={`${accountID}:${donationID}`}
                  accountID={accountID}
                  donationID={donationID}
                  status={donation.data.status}
                  summary={donation.data.useSummary}
                  singleKey={donation.data.keys.length === 1}
                />
              ) : (
                <LoadingState />
              )
            }
          />
        </>
      )}
    </div>
  );
}

function CharityContent() {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchState();
  const tab =
    searchParams.get('tab') === 'donations'
      ? 'donations'
      : searchParams.get('tab') === 'donate'
        ? 'donate'
        : 'models';
  const selectTab = (value: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams({ tab: value });
      // The composer consumes both IDs when the requested key has loaded.
      for (const name of ['preselect_endpoint_id', 'preselect_key_id']) {
        const id = previous.get(name);
        if (id) next.set(name, id);
      }
      return next;
    });
  };
  const session = useUserSession();
  const publicConfig = usePublicConfig();
  const donationIntake = useDonationIntake(tab === 'donate' && Boolean(session.data));
  const steward =
    session.data?.user.effective_level === 5 || session.data?.user.effective_level === 6;
  const accountID = session.data?.user.id;
  const intake = donationIntake.data;
  const configuredDonationNotice = (i18n.resolvedLanguage ?? i18n.language).startsWith('zh')
    ? publicConfig.data?.charityDonationNoticeZh
    : publicConfig.data?.charityDonationNoticeEn;

  return (
    <div className="page economy-page economy-charity-page page--wide">
      <PageHeader
        title={t('user.charity.title')}
        description={tab === 'models' ? t('user.charity.description') : undefined}
        icon="charity"
        actions={
          (tab === 'models' || steward) && (
            <>
              {tab === 'models' && (
                <Link className="nb-btn nb-btn--secondary" to="/keys#client">
                  {t('user.charity.apiAccess')}
                </Link>
              )}
              {steward ? (
                <Link className="nb-btn nb-btn--secondary" to="/steward?tab=charity">
                  {t('user.charity.manageCharity')}
                </Link>
              ) : null}
            </>
          )
        }
      />
      <Tabs
        label={t('user.charity.sections')}
        panelId="charity-section-panel"
        value={tab}
        onChange={selectTab}
        tabs={[
          { value: 'models', id: 'charity-tab-models', label: t('user.charity.tabs.models') },
          {
            value: 'donations',
            id: 'charity-tab-donations',
            label: t('user.charity.tabs.donations'),
          },
          { value: 'donate', id: 'charity-tab-donate', label: t('user.charity.tabs.donate') },
        ]}
      />
      <div className={tab === 'models' ? 'economy-model-workspace' : undefined}>
        <div
          id="charity-section-panel"
          role="tabpanel"
          aria-labelledby={`charity-tab-${tab}`}
          tabIndex={0}
        >
          <section hidden={tab !== 'models'} aria-label={t('user.charity.catalog.modelsList')}>
            <CharityCatalogPanel
              key={accountID ?? 'no-account'}
              accountID={accountID}
              enabled={tab === 'models'}
            />
          </section>
          <section
            hidden={tab !== 'donations'}
            className="nb-stack"
            aria-label={t('user.charity.donationsTitle')}
          >
            {session.data ? (
              <Card className="economy-donation-credit-bar">
                <span>{t('user.charity.presentation.donationCredit')}</span>
                <strong>
                  <CreditAmount value={session.data.user.donation_credit} />
                </strong>
              </Card>
            ) : null}
            {accountID ? (
              <OwnerDonationsPanel accountID={accountID} enabled={tab === 'donations'} />
            ) : (
              <LoadingState />
            )}
          </section>
          <section
            hidden={tab !== 'donate'}
            id="submit-donation"
            aria-label={t('user.charity.submitDonation')}
          >
            {donationIntake.error ? (
              <ErrorState
                error={donationIntake.error}
                onRetry={() => void donationIntake.refetch()}
              />
            ) : intake && intake !== 'open' ? (
              <DonationIntakePanel state={intake} />
            ) : !intake ? (
              <LoadingState />
            ) : null}
            {intake === 'open' && accountID ? (
              <DonationComposer
                key={accountID}
                draftNamespace={accountID}
                notice={configuredDonationNotice}
                enabled={tab === 'donate' && !donationIntake.error && !donationIntake.isFetching}
              />
            ) : null}
          </section>
        </div>
        {tab === 'models' && (
          <aside className="economy-charity-sidebar">
            <Leaderboard board="charity" foldHelp />
            <CharitySafetyNotice />
          </aside>
        )}
      </div>
    </div>
  );
}

export function CharityPage() {
  const { donationId } = useParams<{ donationId?: string }>();
  return (
    <UserPageGate>
      {donationId === undefined ? (
        <CharityContent />
      ) : (
        <DonationDetailContent donationID={donationId} />
      )}
    </UserPageGate>
  );
}
