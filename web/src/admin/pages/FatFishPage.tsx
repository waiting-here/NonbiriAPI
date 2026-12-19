import { useQuery } from '@tanstack/react-query';
import { AvailabilityPanel } from '../features/activities/AvailabilityPanel';
import { availabilityKey, getAvailability } from '../features/activities/availability';
import { useAdminSession } from '../data';
import { Panel, PanelBody, Tabs } from '@shared/components/ui';
import { Link, useSearchParams } from 'react-router';
import { usePictureBookText } from '@shared/picturebook/copy';
import { PageHeader, LoadingState, ErrorState } from '@shared/components/States';
import { useActivityText } from '@shared/limitedactivities/copy';
import { LevelManager } from '../features/fatfish/LevelEditor';
import { PeriodManager } from '../features/fatfish/PeriodEditor';
import '../features/fatfish/fatfish.css';
import '../features/fatfish/studio.css';
export function FatFishPage() {
  const text = useActivityText();
  const copy = usePictureBookText();
  const [params, setParams] = useSearchParams();
  const selected = params.get('tab');
  const tab = selected === 'periods' || selected === 'availability' ? selected : 'levels';
  const session = useAdminSession();
  const account = session.data?.admin.username ?? '';
  const config = useQuery({
    queryKey: availabilityKey('fat-fish', account),
    queryFn: () => getAvailability('fat-fish'),
    enabled: !!account && !session.error && !session.isFetching && tab !== 'levels',
    refetchOnWindowFocus: false,
  });
  return (
    <div className={tab === 'availability' ? 'page' : 'page fatfish-admin'}>
      <PageHeader
        title={text('common.fatFish')}
        description={copy(
          '先制作和试玩关卡，再编排并发布期次。全站开放时间和期次时间都要覆盖计划的游玩时段。',
          'Create and playtest levels, then arrange and publish a period. Both schedules must cover the planned play time.',
        )}
        back={
          <Link to="/limited-activities">{copy('返回限时活动', 'Back to limited activities')}</Link>
        }
      />
      <Tabs
        label={text('common.fatFishAdministration')}
        value={tab}
        onChange={(tab) => setParams({ tab })}
        tabs={[
          { value: 'levels', label: text('common.levelsAndVersions') },
          { value: 'periods', label: text('common.periodsAndNodes') },
          { value: 'availability', label: copy('全站开放时间', 'Activity availability') },
        ]}
      >
        {tab === 'availability' ? (
          <>
            {config.isPending && <LoadingState />}
            {config.error && (
              <ErrorState error={config.error} onRetry={() => void config.refetch()} />
            )}
            {config.data && (
              <AvailabilityPanel key={account} account={account} detail={config.data} />
            )}
          </>
        ) : (
          <Panel>
            <PanelBody>
              {tab === 'levels' ? (
                <LevelManager />
              ) : (
                <PeriodManager key={account} availability={config.data} />
              )}
            </PanelBody>
          </Panel>
        )}
      </Tabs>
    </div>
  );
}
