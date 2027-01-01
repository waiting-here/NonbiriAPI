import {
  Field,
  Fields,
  FormActions,
  Note,
  StatusBadge,
  WrappingSelect,
} from '@shared/components/ui';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { withWordBreaks } from '@shared/components/messageText';
import { useActivityReadRetry } from '../../components/useActivityReadRetry';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SectionHead,
} from '@shared/components/States';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { isApiError } from '@shared/query/http';
import {
  decodeSupply,
  exchange,
  exchangeCost,
  getDetail,
  getDirectory,
  getWallet,
  type ActivityAsset,
  type ActivityDetail,
  type ExchangeInput,
  type ExchangeResult,
} from '@shared/limitedactivities/api';
import { currencyLabel, statusLabel, useActivityText } from '@shared/limitedactivities/copy';
import { ActivityTime } from '../../components/ActivityTime';
import { useUserSession } from '../../data';
import { UserPageGate } from '../../components/UserPageGate';
import { economySessionRequest } from '../economy/queries';
import { creditHistoryKeys } from '../credits/queries';
import { ExactCredits, ExactCount } from '../core/components';
import '@shared/limitedactivities/limited.css';
import pictureBookCover from '@shared/limitedactivities/picture-book-cover.webp';
import { limitedActivityKeys } from './queries';
const nextStep = {
  scheduled: 'common.nextScheduled',
  paused: 'common.nextPaused',
  ended: 'common.nextEnded',
  unavailable: 'common.nextUnavailable',
  unconfigured: 'common.nextUnconfigured',
  open: 'common.nextOpen',
} as const;
export function LimitedActivitiesSection({
  hideEmpty = false,
  children,
  nextHeading,
  onDirectoryReady,
}: {
  hideEmpty?: boolean;
  children?: ReactNode;
  nextHeading?: () => HTMLHeadingElement | null;
  onDirectoryReady?: (ready: boolean) => void;
} = {}) {
  const text = useActivityText(),
    session = useUserSession(),
    client = useQueryClient(),
    account = session.data?.user.id ?? '';
  const query = useQuery({
    queryKey: [...limitedActivityKeys.root(account), 'directory'],
    queryFn: () => economySessionRequest(client, getDirectory, account),
    enabled: !!account && !session.error && !session.isFetching,
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const read = useActivityReadRetry(query, heading, { nextHeading });
  useLayoutEffect(() => {
    onDirectoryReady?.(!query.isPending);
  }, [query.isPending, onDirectoryReady]);
  if (hideEmpty && query.data?.length === 0 && !query.error && !children) return null;
  return (
    <section className="limited-section" aria-label={text('common.limitedTimeActivities')}>
      <SectionHead title={text('common.limitedTimeActivities')} headingRef={heading} />
      {read.feedback ?? (query.isPending ? <LoadingState /> : null)}
      {query.data?.length === 0 && !query.error && !children ? (
        <EmptyState title={text('common.noLimitedTimeActivitiesAreListed')} body="" />
      ) : null}
      {(query.data?.length ?? 0) > 0 ? (
        <div className="limited-grid">
          {query.data?.map((activity) => {
            const isBook = activity.key === 'picture-book';
            const name = withWordBreaks(
              isBook ? text('common.pictureBook') : text('common.fatFish'),
              ['喵帕斯', '绘本', '饲养', '大肥鱼'],
            );
            return (
              <Link
                key={activity.key}
                className="card limited-entry"
                to={'/activities/' + activity.key}
              >
                <div className={`limited-entry__cover limited-entry__cover--${activity.cover_key}`}>
                  {isBook ? (
                    <img
                      src={pictureBookCover}
                      alt={text('common.rengeCarefullyDrawingASimplePictureOn')}
                      width="1280"
                      height="720"
                    />
                  ) : (
                    <img
                      src="/assets/fatfish/cover.png"
                      alt={text('common.fatFishMoveObstaclesAndHappilyHead')}
                      width="1536"
                      height="1024"
                      loading="lazy"
                    />
                  )}
                </div>
                <div className="limited-entry__copy">
                  <div className="limited-entry__head">
                    <h3>{name}</h3>
                    <StatusBadge
                      tone={
                        activity.status === 'open'
                          ? 'ok'
                          : activity.status === 'paused' || activity.status === 'unavailable'
                            ? 'warn'
                            : activity.status === 'scheduled'
                              ? 'info'
                              : 'neutral'
                      }
                    >
                      <span>
                        {withWordBreaks(statusLabel(activity.status, text), [
                          '活动',
                          '尚未',
                          '开始',
                          '暂停',
                          '结束',
                          '配置',
                          '不可用',
                        ])}
                      </span>
                    </StatusBadge>
                  </div>
                  <p>
                    {withWordBreaks(
                      isBook
                        ? text('common.openThePictureBookAndCollectSketch')
                        : text('common.moveObstaclesAndGuideHungryFatFish'),
                      [
                        '准备好',
                        '草稿纸',
                        '画笔',
                        '报价',
                        '脑洞',
                        '画出来',
                        '饿了',
                        '满了',
                        '搭好',
                      ],
                    )}
                  </p>
                  {activity.starts_at !== null && activity.ends_at !== null && (
                    <p className="limited-entry__schedule">
                      <span>{text('common.schedule')}: </span>
                      <ActivityTime at={activity.starts_at} /> —{' '}
                      <ActivityTime at={activity.ends_at} />
                    </p>
                  )}
                  <p className="limited-entry__next">
                    {withWordBreaks(text(nextStep[activity.status]), [
                      '当前',
                      '暂停',
                      '活动',
                      '查看',
                      '详情',
                      '规则',
                      '资格',
                      '费用',
                      '参加',
                      '本期',
                      '结束',
                      '进入',
                      '时间',
                      '显示',
                      '安排',
                      '开始',
                      '开放',
                      '记录',
                      '无法',
                      '稍后',
                    ])}
                  </p>
                  <span className="limited-entry__action">
                    {withWordBreaks(text('common.viewActivity'), ['查看', '活动'])}: {name}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      ) : null}
      {children && <div className="limited-grid">{children}</div>}
    </section>
  );
}
function ActivityInformation({ detail }: { readonly detail: ActivityDetail }) {
  const text = useActivityText();
  return (
    <Note
      tone={
        detail.status === 'open'
          ? 'ok'
          : detail.status === 'paused' || detail.status === 'unavailable'
            ? 'warn'
            : 'info'
      }
      title={statusLabel(detail.status, text)}
    >
      {detail.starts_at !== null && detail.ends_at !== null ? (
        <p>
          <ActivityTime at={detail.starts_at} /> — <ActivityTime at={detail.ends_at} />
        </p>
      ) : null}
      <p>{text('common.balancesAndRecordsContinueWhenTheActivity')}</p>
    </Note>
  );
}
function ExchangePanel({
  account,
  detail,
  refreshing,
}: {
  readonly account: string;
  readonly detail: ActivityDetail;
  readonly refreshing: boolean;
}) {
  const text = useActivityText(),
    client = useQueryClient();
  const [asset, setAsset] = useState<ActivityAsset>('sketch_paper'),
    [quantity, setQuantity] = useState('1'),
    [receipt, setReceipt] = useState<ExchangeResult | null>(null);
  const wallet = useQuery({
    queryKey: limitedActivityKeys.wallet(account),
    queryFn: () => economySessionRequest(client, getWallet, account),
  });
  const refresh = () => client.invalidateQueries({ queryKey: limitedActivityKeys.root(account) });
  const operation = useRetainedOperation(
    (input: ExchangeInput, key: string) =>
      economySessionRequest(client, () => exchange(input, key), account),
    async (_input, error) => {
      // Conflicts need a fresh price. Only a successful or uncertain write
      // can have changed the owner's credit history.
      await Promise.all([
        refresh(),
        !error || responseOutcomeUnknown(error)
          ? client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) })
          : undefined,
      ]);
    },
    ['user', 'limited-activities'],
  );
  const uncertain = operation.outcome === 'unknown';
  const locked = operation.isPending || uncertain;
  const supply = decodeSupply(detail.module_config);
  const price = asset === 'sketch_paper' ? supply.paper_price : supply.brush_price;
  const previous = operation.variables;
  const request = locked && previous ? previous : { asset, quantity, expected_unit_price: price };
  const cost = exchangeCost(request.expected_unit_price, request.quantity);
  const exceedsSupply =
    asset === 'sketch_brush' && cost !== null && BigInt(quantity) > BigInt(supply.brush_remaining);
  const waiting = refreshing || wallet.isFetching || !wallet.data || wallet.isError;
  const canExchange = !waiting && detail.status === 'open' && cost !== null && !exceedsSupply;
  const priceChanged = previous && previous.expected_unit_price !== price;
  const reset = () => {
    operation.reset();
    setReceipt(null);
  };
  const submit = () => {
    if (operation.isPending || (uncertain ? !previous : !canExchange)) return;
    setReceipt(null);
    operation.mutate(request, {
      onSuccess: setReceipt,
      onError: (error) => {
        if (
          isApiError(error) &&
          ['resource_limit_exceeded', 'insufficient_credits', 'feature_disabled'].includes(
            error.code,
          )
        )
          void refresh();
      },
    });
  };
  return (
    <Card className="limited-exchange-card">
      <h2>{text('common.activityWalletAndExchange')}</h2>
      {wallet.isPending ? (
        <LoadingState />
      ) : wallet.error ? (
        <ErrorState error={wallet.error} onRetry={() => void wallet.refetch()} />
      ) : null}
      <div className="limited-exchange-layout">
        <div className="limited-wallet-panel">
          {wallet.data ? (
            <dl className="limited-facts">
              <dt>{text('common.generalCredits')}</dt>
              <dd>
                <ExactCredits value={wallet.data.general} />
              </dd>
              <dt>{text('common.sketchPaper')}</dt>
              <dd>
                <ExactCount value={wallet.data.sketch_paper} />
              </dd>
              <dt>{text('common.paintBrushes')}</dt>
              <dd>
                <ExactCount value={wallet.data.sketch_brush} />
              </dd>
            </dl>
          ) : null}
          <p className="limited-wallet-panel__supply">
            {text('common.brushesRemainingAcrossTheSite')}:{' '}
            <ExactCount value={supply.brush_remaining} /> / <ExactCount value={supply.brush_cap} />
          </p>
        </div>
        <div className="limited-exchange-main">
          <p className="nb-small nb-muted">
            {text('common.exchangeGeneralCreditsForActivityCurrencyExchanges')}
          </p>
          <form
            className="limited-form"
            onChange={reset}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <fieldset disabled={locked}>
              <Fields>
                <Field label={text('common.currency')} size="short">
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={asset}
                      onChange={(event) => setAsset(event.target.value as ActivityAsset)}
                      options={[
                        { value: 'sketch_paper', label: currencyLabel('sketch_paper', text) },
                        { value: 'sketch_brush', label: currencyLabel('sketch_brush', text) },
                      ]}
                    />
                  )}
                </Field>
                <Field
                  label={text('common.quantity')}
                  size="short"
                  error={cost === null ? text('common.invalidQuantity') : undefined}
                >
                  {(props) => (
                    <input
                      {...props}
                      className="limited-exchange-quantity"
                      value={quantity}
                      inputMode="numeric"
                      onChange={(event) => setQuantity(event.target.value)}
                      required
                    />
                  )}
                </Field>
              </Fields>
            </fieldset>
            {uncertain ? (
              <p role="status">{text('common.thePreviousResultIsUnconfirmedRetryThe')}</p>
            ) : null}
            {!locked && exceedsSupply && !waiting ? (
              <Note
                tone="warn"
                action={
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary"
                    onClick={() => void refresh()}
                  >
                    {text('common.reloadSupply')}
                  </button>
                }
              >
                {text('common.brushLimit')}
              </Note>
            ) : null}
            {!waiting && operation.outcome === 'conflict' ? (
              <Note tone="warn">
                {priceChanged && previous ? (
                  <>
                    {text('common.reviewPrice')} {text('common.earlierPrice')}{' '}
                    <ExactCredits value={previous.expected_unit_price} />
                  </>
                ) : (
                  text('common.reviewExchange')
                )}
              </Note>
            ) : null}
            {operation.outcome === 'failed' && !exceedsSupply ? (
              <ErrorState error={operation.error} />
            ) : null}
            <div className="limited-exchange-footer">
              <div className="limited-exchange-cost">
                <span className="nb-small nb-muted">
                  {text('common.pricePerItem')} <ExactCredits value={request.expected_unit_price} />
                </span>
                <span>
                  {text('common.totalDue')}{' '}
                  <output>{cost === null ? '—' : <ExactCredits value={cost} />}</output>
                </span>
              </div>
              <FormActions>
                <button
                  className="nb-btn nb-btn--primary"
                  type="submit"
                  disabled={operation.isPending || (!uncertain && !canExchange)}
                >
                  {uncertain ? text('common.retryTheSameExchange') : text('common.confirmExchange')}
                </button>
              </FormActions>
            </div>
          </form>
          {receipt ? (
            <Note tone="ok">
              {text('common.exchanged')} <ExactCount value={receipt.receipt.quantity} />{' '}
              {currencyLabel(receipt.receipt.asset, text)} · {text('common.generalCreditsCharged')}{' '}
              <ExactCredits value={receipt.receipt.cost} />
            </Note>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
function PictureBookContent({
  account,
  children,
}: {
  readonly account: string;
  readonly children?: ReactNode;
}) {
  const text = useActivityText(),
    client = useQueryClient();
  const query = useQuery({
    queryKey: limitedActivityKeys.detail(account),
    queryFn: () => economySessionRequest(client, getDetail, account),
  });
  return (
    <div className="page picturebook-page">
      <PageHeader
        title={text('common.pictureBook')}
        eyebrow={text('common.limitedTimeActivity')}
        back={<Link to="/activities">{text('common.backToActivities')}</Link>}
      />
      {query.isPending ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {query.data && (!query.error || responseOutcomeUnknown(query.error)) ? (
        <>
          <ActivityInformation detail={query.data} />
          <ExchangePanel
            account={account}
            detail={query.data}
            refreshing={query.isFetching || query.isError}
          />
          {children}
        </>
      ) : null}
    </div>
  );
}
export function PictureBookPage({ children }: { readonly children?: ReactNode }) {
  const session = useUserSession(),
    account = session.data?.user.id;
  return (
    <UserPageGate>
      {account ? (
        <PictureBookContent key={account} account={account}>
          {children}
        </PictureBookContent>
      ) : null}
    </UserPageGate>
  );
}
