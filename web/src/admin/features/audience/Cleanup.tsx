import { ReportPeriod } from '../ReportPeriod';
import { Link } from 'react-router';
import { Panel } from '@shared/components/ui';
import { auditLink, auditView, periodDates, points, siteStamp, type Report } from './report';
import { useStatsCopy } from './copy';

export function Cleanup({ report, retained }: { report: Report; retained: boolean }) {
  const { tr, language } = useStatsCopy();
  const { cleanup: r } = report;
  if (!r) return null;
  const number = (n: number) => n.toLocaleString(language);
  const assets = [
    ['general', r.general_milli],
    ['game', r.game_milli],
  ] as const;
  return (
    <div id="cleanup" tabIndex={-1} className="activity-cleanup">
      <Panel>
        <div className="activity-heading">
          <h2>
            {tr('cleanup')}{' '}
            <small>
              {tr('entire')} · <ReportPeriod dates={periodDates(report.period)} />
            </small>
          </h2>
          <Link to="/inactivity-policy">{tr('policy')}</Link>
        </div>
        <p className="activity-hint">
          {tr('cleanupHelp')}{' '}
          {report.period.through === report.today &&
            report.offset_minutes != null &&
            tr('latestAudit', { time: siteStamp(report.now, report.offset_minutes) })}
        </p>
        {retained && (
          <p className="activity-hint" role="status">
            {tr('previousResult')}
          </p>
        )}
        <dl>
          <div>
            <dt>{tr('peopleAffected')}</dt>
            <dd>
              {r.people == null ? (
                <>
                  <strong>—</strong>
                  <small>{tr('deidentified')}</small>
                </>
              ) : (
                <strong>{number(r.people)}</strong>
              )}
            </dd>
          </div>
          <div>
            <dt>{tr('decayed')}</dt>
            <dd>
              <strong>{number(r.decay)}</strong>
              <small>{tr('noCharge', { n: number(r.no_charge) })}</small>
            </dd>
          </div>
          <div>
            <dt>{tr('protected')}</dt>
            <dd>
              <strong>{number(r.protection)}</strong>
              <small>{tr('protectedNow', { n: number(r.protected_now) })}</small>
            </dd>
          </div>
          {assets.map(([key, value]) => {
            const link = !retained && auditLink(report, key);
            const action = auditView(report) === 'series' ? tr('openSeries') : tr('openAudit');
            return (
              <div key={key} className="activity-balance">
                <dt>{tr(key)}</dt>
                <dd>
                  <strong>{points(value, language)}</strong>
                  {link && (
                    <Link to={link} aria-label={tr(key) + ' · ' + action}>
                      {action}
                    </Link>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
        {report.period.days > 366 && <p className="activity-hint">{tr('tooLong')}</p>}
      </Panel>
    </div>
  );
}
