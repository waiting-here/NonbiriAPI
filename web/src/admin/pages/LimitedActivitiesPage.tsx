import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Panel, PanelBody, PanelHead, Tabs } from '@shared/components/ui';
import { usePictureBookText } from '@shared/picturebook/copy';
import { useActivityText } from '@shared/limitedactivities/copy';
import { formatCount } from '@shared/utils/formatNumber';
import { useAdminSession } from '../data';
import { ButtonLink } from '../features/operations/ButtonLink';
import { AvailabilityPanel } from '../features/activities/AvailabilityPanel';
import { AvailabilityBadges, ActivitySchedule } from '../features/activities/ActivitySchedule';
import { availabilityKey, getAvailability } from '../features/activities/availability';
import './limited-activities.css';

export type PictureBookSection = 'exchange' | 'service' | 'models' | 'recovery';
type Props = {
  children?:
    | ReactNode
    | ((
        section: PictureBookSection,
        pending: 'dirty' | 'locked' | undefined,
        review: () => void,
      ) => ReactNode);
};
export function LimitedActivitiesPage({ children }: Props) {
  const [params] = useSearchParams();
  const initial = params.get('section');
  const pictureBook = params.get('activity') === 'picture-book';
  return (
    <ActivityView
      key={pictureBook ? (initial ?? 'exchange') : 'overview'}
      pictureBook={pictureBook}
      initial={
        initial === 'models' || initial === 'service' || initial === 'recovery'
          ? initial
          : 'exchange'
      }
    >
      {children}
    </ActivityView>
  );
}
function ActivityView({
  children,
  pictureBook,
  initial,
}: Props & { pictureBook: boolean; initial: PictureBookSection }) {
  const [section, setSection] = useState(initial);
  const [pending, setPending] = useState<'dirty' | 'locked'>();
  const copy = usePictureBookText(),
    text = useActivityText(),
    session = useAdminSession();
  const account = session.data?.admin.username ?? '';
  const enabled = !!account && !session.error && !session.isFetching;
  const query = useQuery({
    queryKey: availabilityKey('picture-book', account),
    queryFn: () => getAvailability('picture-book'),
    enabled,
    refetchOnWindowFocus: false,
  });
  const fish = useQuery({
    queryKey: availabilityKey('fat-fish', account),
    queryFn: () => getAvailability('fat-fish'),
    enabled: enabled && !pictureBook,
    refetchOnWindowFocus: false,
  });
  const tabs = [
    { value: 'exchange' as const, label: copy('开放与兑换', 'Availability and exchange') },
    { value: 'service' as const, label: copy('图片生成服务', 'Image generation service') },
    { value: 'models' as const, label: copy('模型目录', 'Model catalog') },
    { value: 'recovery' as const, label: copy('保护与恢复', 'Protection and recovery') },
  ].map((tab) => ({
    ...tab,
    id: `picture-book-tab-${tab.value}`,
    panelId: `picture-book-panel-${tab.value}`,
  }));
  const bookPath = '/limited-activities?activity=picture-book',
    fishPath = '/limited-activities/fat-fish';
  return (
    <div className="page">
      <PageHeader
        title={
          pictureBook
            ? copy('喵帕斯的绘本', 'Nyanpasu’s picture book')
            : text('common.limitedTimeActivities')
        }
        description={
          pictureBook
            ? copy(
                '排期和兑换价格在这里生效。接入绘图服务后，在模型目录选择开放的模型。',
                'Set the schedule and exchange prices. Connect an image service, then choose which models to offer.',
              )
            : copy(
                '先看全站开放时间，再调整绘图服务或安排游戏期次。',
                'Check activity schedules, configure the image service or publish a game period.',
              )
        }
        back={
          pictureBook ? (
            <Link to="/limited-activities">
              {copy('返回限时活动', 'Back to limited activities')}
            </Link>
          ) : undefined
        }
        actions={
          !pictureBook ? (
            <div className="nb-actions">
              <ButtonLink size="sm" to="/activities">
                {copy('常驻活动', 'Regular activities')}
              </ButtonLink>
              <ButtonLink size="sm" to="/rewards">
                {copy('奖励与兑换码', 'Rewards and redemption codes')}
              </ButtonLink>
            </div>
          ) : undefined
        }
      />
      {session.isPending ? (
        <LoadingState />
      ) : session.error || !account ? (
        <ErrorState error={session.error} />
      ) : !pictureBook ? (
        <div className="limited-activities-grid">
          {[
            {
              title: copy('喵帕斯的绘本', 'Nyanpasu’s picture book'),
              query,
              links: tabs.map((tab) => ({
                label: tab.label,
                to: tab.value === 'exchange' ? bookPath : bookPath + '&section=' + tab.value,
              })),
            },
            {
              title: text('common.fatFish'),
              query: fish,
              links: [
                {
                  label: copy('全站开放时间', 'Activity availability'),
                  to: fishPath + '?tab=availability',
                },
                { label: text('common.periodsAndNodes'), to: fishPath + '?tab=periods' },
                { label: text('common.levelsAndVersions'), to: fishPath },
              ],
            },
          ].map(({ title, query, links }) => (
            <Panel key={title}>
              <PanelHead
                title={title}
                actions={query.data && <AvailabilityBadges detail={query.data} />}
              />
              <PanelBody>
                <div className="limited-overview">
                  {query.isPending && <LoadingState />}
                  {query.error && (
                    <ErrorState error={query.error} onRetry={() => void query.refetch()} />
                  )}
                  {query.data && (
                    <>
                      <ActivitySchedule detail={query.data} />
                      {query.data.key === 'picture-book' ? (
                        <p className="nb-small nb-muted">
                          {copy('画笔剩余 / 累计上限', 'Brushes remaining / cap')}{' '}
                          {formatCount(query.data.module_config.brush_remaining).display} /{' '}
                          {formatCount(query.data.module_config.brush_cap).display}
                        </p>
                      ) : (
                        <p className="nb-small nb-muted">
                          {copy(
                            '开放时间内，还需有已发布的期次，玩家才能发起挑战。',
                            'An active, published period is also required to start challenges.',
                          )}
                        </p>
                      )}
                    </>
                  )}
                  <div className="nb-actions">
                    {links.map(({ to, label }, i) => (
                      <ButtonLink key={to} to={to} variant={i === 0 ? 'secondary' : 'link'}>
                        {label}
                      </ButtonLink>
                    ))}
                  </div>
                </div>
              </PanelBody>
            </Panel>
          ))}
        </div>
      ) : (
        <>
          <Tabs
            label={copy('绘本设置', 'Picture book settings')}
            value={section}
            tabs={tabs}
            onChange={setSection}
          />
          <div
            id="picture-book-panel-exchange"
            role="tabpanel"
            aria-labelledby="picture-book-tab-exchange"
            hidden={section !== 'exchange'}
          >
            {query.isPending && <LoadingState />}
            {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
            {query.data && (
              <AvailabilityPanel
                key={account}
                detail={query.data}
                account={account}
                onPending={typeof children === 'function' ? setPending : undefined}
              />
            )}
          </div>
          {typeof children === 'function'
            ? children(section, pending, () => setSection('exchange'))
            : children}
        </>
      )}
    </div>
  );
}
