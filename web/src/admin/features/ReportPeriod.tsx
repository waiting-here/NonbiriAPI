import './reportPeriod.css';

// Each timestamp should stay together when the range spans two lines.
export function ReportPeriod({ dates: [from, through] }: { dates: readonly [string, string?] }) {
  return (
    <span className="report-period">
      <time dateTime={from.replace(' ', 'T')}>{from}</time>
      {through && (
        <>
          {' '}
          – <time dateTime={through.replace(' ', 'T')}>{through}</time>
        </>
      )}
    </span>
  );
}
