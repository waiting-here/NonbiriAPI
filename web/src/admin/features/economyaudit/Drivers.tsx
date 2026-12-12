import { useState } from 'react';
import { Button, DataTable, Field, Segmented } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { type Asset, type Channel } from './api';
import { Figure } from './AuditParts';
import { channelLabel, reasonLabel, useEconomyText } from './copy';
import {
  contributions,
  impact,
  incoming,
  magnitude,
  net,
  outgoing,
  ranked,
  shareWidth,
  type Basis,
  type Contribution,
  type SortBy,
} from './flow';

interface SourceData {
  rows: readonly Channel[];
  previous: readonly Channel[] | null;
  asset: Asset;
  busy: boolean;
}

function BasisSwitch({ basis, change }: { basis: Basis; change: (value: Basis) => void }) {
  const t = useEconomyText();
  return (
    <Segmented
      label={t('统计对象', 'Measure')}
      value={basis}
      onChange={change}
      options={[
        { value: 'wallet', label: t('钱包', 'Wallets') },
        { value: 'supply', label: t('发行', 'Supply') },
      ]}
    />
  );
}

export function Drivers({
  rows,
  previous,
  asset,
  busy,
  open,
}: SourceData & { open: (channel: string, basis: Basis, sort: SortBy) => void }) {
  const t = useEconomyText();
  const [basis, setBasis] = useState<Basis>('wallet');
  const [sort, setSort] = useState<'impact' | 'change'>('impact');
  const compare = sort === 'change' && previous !== null;
  const effective = compare ? 'change' : 'impact';
  const source = contributions(rows, previous, 'channel');
  const ordered = ranked(source, basis, effective);
  const value = (part: Contribution) => impact(part, basis, compare);
  const maximum = ordered.length > 0 ? magnitude(value(ordered[0])) : 0n;
  const gains = ordered.filter((row) => value(row) > 0n);
  const losses = ordered.filter((row) => value(row) < 0n);
  function group(label: string, parts: Contribution[]) {
    if (!parts.length) return null;
    return (
      <section className="audit-driver-group">
        <h4>{label}</h4>
        {parts.slice(0, 3).map((part) => (
          <button
            key={part.channel}
            className="audit-driver"
            disabled={busy}
            onClick={() => open(part.channel, basis, effective)}
          >
            <span>{channelLabel(part.channel, t)}</span>
            <Figure asset={asset} value={value(part)} signed />
            <span className="audit-driver-track" aria-hidden="true">
              <span
                className={value(part) > 0n ? 'gain' : 'loss'}
                style={{ width: shareWidth(value(part), maximum) + '%' }}
              />
            </span>
          </button>
        ))}
      </section>
    );
  }
  return (
    <section className="audit-drivers">
      <div className="audit-row">
        <h3>{t('影响最大的业务', 'Largest drivers')}</h3>
        <BasisSwitch basis={basis} change={setBasis} />
      </div>
      {previous && (
        <div className="audit-options">
          {(['impact', 'change'] as const).map((k) => (
            <Button
              key={k}
              size="sm"
              variant="ghost"
              aria-pressed={k === effective}
              onClick={() => setSort(k)}
            >
              {k === 'impact' ? t('本期净额', 'Net amount') : t('比上期变化', 'Change vs previous')}
            </Button>
          ))}
        </div>
      )}
      {group(
        compare
          ? t('净额增加', 'Net change rose')
          : basis === 'wallet'
            ? t('钱包增加', 'Wallet gains')
            : t('净发行', 'Net issued'),
        gains,
      )}
      {group(
        compare
          ? t('净额减少', 'Net change fell')
          : basis === 'wallet'
            ? t('钱包减少', 'Wallet losses')
            : t('净回收', 'Net retired'),
        losses,
      )}
      {maximum === 0n && (
        <p className="audit-explainer">
          {rows.length === 0 && !compare
            ? t('本期没有流水。', 'No entries in this period.')
            : compare
              ? t('各项净额与上期相同。', 'All net amounts match the previous period.')
              : t('各项收支相抵，净额为零。', 'All net amounts are zero.')}
        </p>
      )}
      <Button variant="link" size="sm" disabled={busy} onClick={() => open('', basis, effective)}>
        {t('查看全部业务', 'See all channels')} →
      </Button>
    </section>
  );
}

export interface Focus {
  channel: string;
  basis: Basis;
  sort: SortBy;
}

export function ChannelDetails({
  rows,
  previous,
  asset,
  busy,
  focus,
  select,
  update,
}: SourceData & {
  focus: Focus;
  select: (kind: string, channel: string, priorOnly: boolean) => void;
  update: (focus: Focus) => void;
}) {
  const t = useEconomyText();
  const { basis, channel } = focus;
  const sort = focus.sort === 'change' && !previous ? 'impact' : focus.sort;
  const parts = contributions(rows, previous, 'kind');
  const channels = Array.from(new Set(parts.map((p) => p.channel)));
  if (channel && !channels.includes(channel)) channels.push(channel);
  const filtered = channel ? parts.filter((p) => p.channel === channel) : parts;
  const ordered = ranked(filtered, basis, sort);
  const subtotal = channel
    ? contributions(rows, previous, 'channel').find((part) => part.channel === channel)
    : null;
  const inflow = basis === 'wallet' ? t('钱包入账', 'Wallet in') : t('发行', 'Issued');
  const outflow = basis === 'wallet' ? t('钱包支出', 'Wallet out') : t('回收', 'Retired');
  const label = basis === 'wallet' ? t('钱包净变化', 'Wallet change') : t('净发行', 'Net issued');
  const priorLabel = t('较上期变化', 'Change');
  const count = t('本期笔数', 'Entries');
  const priorOnly = (part: Contribution) => part.current.operations === '0' && part.prior !== null;
  return (
    <div className="audit-channel-details">
      <div className="audit-channel-filters">
        <BasisSwitch basis={basis} change={(next) => update({ ...focus, basis: next })} />
        <Field label={t('业务', 'Business')}>
          {(props) => (
            <select
              {...props}
              value={channel}
              onChange={(e) => update({ ...focus, channel: e.target.value })}
            >
              <option value="">{t('全部业务', 'All channels')}</option>
              {channels.map((name) => (
                <option key={name} value={name}>
                  {channelLabel(name, t)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('排序', 'Sort by')}>
          {(props) => (
            <select
              {...props}
              value={sort}
              onChange={(e) => update({ ...focus, sort: e.target.value as SortBy })}
            >
              <option value="impact">{t('净额影响最大', 'Largest net amount')}</option>
              {previous && <option value="change">{t('与上期差异最大', 'Biggest change')}</option>}
              <option value="incoming">{inflow}</option>
              <option value="outgoing">{outflow}</option>
              <option value="operations">{count}</option>
            </select>
          )}
        </Field>
        {channel && (
          <Button variant="link" onClick={() => update({ ...focus, channel: '' })}>
            {t('看全部业务', 'Show all channels')}
          </Button>
        )}
      </div>
      {subtotal && (
        <div className="audit-subtotal">
          <strong>{channelLabel(channel, t)}</strong>
          <span>
            {label} <Figure value={net(subtotal.current, basis)} asset={asset} signed />
          </span>
          {subtotal.prior && (
            <span>
              {priorLabel} <Figure value={impact(subtotal, basis, true)} asset={asset} signed />
            </span>
          )}
          <span>
            {t('站内转账', 'Internal transfers')}{' '}
            <Figure value={subtotal.current.internal_transfer} asset={asset} />
          </span>
          <span>
            {count} {formatCount(subtotal.current.operations).display}
          </span>
        </div>
      )}
      <p className="audit-explainer">
        {basis === 'wallet'
          ? t(
              '预扣和退回分别列出。点业务名称只查这一项的逐笔明细。',
              'Holds and refunds have separate rows. Select a channel name to see just that operation.',
            )
          : t(
              '只要仍在站内流转，净发行就是零。点业务名称查看对应流水。',
              'Transfers within the site have zero net issuance. Select a channel name to inspect its entries.',
            )}
        {previous && (
          <>
            {' '}
            {t(
              '「较上期变化」是本期净额减去上期净额。',
              'The comparison subtracts the previous net amount from this one.',
            )}
          </>
        )}
      </p>
      {ordered.length === 0 ? (
        <p>{t('这个时间范围内没有匹配的流水。', 'No matching entries in this time range.')}</p>
      ) : (
        <DataTable
          dense
          caption={t('点业务名称查看对应流水', 'Open a channel to inspect its ledger entries')}
          rows={ordered}
          rowKey={(p) => p.channel + '/' + p.kind}
          tableClassName="audit-breakdown"
          columns={[
            {
              key: 'channel',
              header: t('业务与操作', 'Business and operation'),
              cell: 'title',
              render: (part) => (
                <div className="audit-item">
                  <Button
                    size="sm"
                    variant="link"
                    disabled={busy}
                    aria-label={
                      channelLabel(part.channel, t) +
                      ' · ' +
                      reasonLabel(part.kind!, t) +
                      (priorOnly(part) ? t('（上期）', ' (previous period)') : '')
                    }
                    onClick={() => select(part.kind!, part.channel, priorOnly(part))}
                  >
                    <span>{channelLabel(part.channel, t)}</span>
                    <span className="nb-sub">
                      {reasonLabel(part.kind!, t)}
                      {!part.known ? ' · ' + t('未分类', 'Unclassified') : ''}
                    </span>
                    {priorOnly(part) && (
                      <span className="nb-sub">
                        {t(
                          '本期无流水，点此查上期',
                          'Only active last period. Open previous entries.',
                        )}
                      </span>
                    )}
                  </Button>
                </div>
              ),
            },
            {
              key: 'in',
              header: inflow,
              mobileLabel: inflow,
              cell: 'meta',
              align: 'num',
              render: (part) => <Figure value={incoming(part.current, basis)} asset={asset} />,
            },
            {
              key: 'out',
              header: outflow,
              mobileLabel: outflow,
              cell: 'meta',
              align: 'num',
              render: (part) => <Figure value={outgoing(part.current, basis)} asset={asset} />,
            },
            {
              key: 'net',
              header: label,
              mobileLabel: label,
              cell: 'meta',
              align: 'num',
              render: (part) => (
                <strong>
                  <Figure value={net(part.current, basis)} asset={asset} signed />
                </strong>
              ),
            },
            ...(previous
              ? [
                  {
                    key: 'delta',
                    header: priorLabel,
                    mobileLabel: priorLabel,
                    cell: 'meta' as const,
                    align: 'num' as const,
                    render: (part: Contribution) => (
                      <Figure value={impact(part, basis, true)} asset={asset} signed />
                    ),
                  },
                ]
              : []),
            {
              key: 'count',
              header: count,
              mobileLabel: count,
              cell: 'meta',
              align: 'num',
              render: (part) => formatCount(part.current.operations).display,
            },
          ]}
        />
      )}
    </div>
  );
}
