import { useQueries, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Icon } from '@shared/components/Icon';
import { Affix, Button, Field, Note, Segmented } from '@shared/components/ui';
import { SuggestInput } from '@shared/components/ui/SuggestInput';
import { apiFetch } from '@shared/query/http';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { formatDateTime, useDateTimeFormatter } from '@shared/utils/datetime';
import { formatCount } from '@shared/utils/formatNumber';
import {
  conditionKeys,
  conditionKind,
  discordStatusKey,
  labelOf,
  makeCondition,
  makeGuild,
  modeKeys,
  needsBot,
  rulePreview,
  selectedRoles,
  shortLabel,
  usesGuild,
  type Condition,
  type DiscordDraft,
  type Group,
  type Guild,
  type Role,
  type Rule,
  type Server,
} from './discordRules';
import './discord-access.css';

type BotStatus = {
  configured: boolean;
  connected: boolean;
  last_check_at: number;
  last_event_at: number;
  allowed: number;
  denied: number;
  unknown: number;
  guild?: { id: string; name: string; roles: Role[] };
  lookup_error?: boolean;
  retry_at?: number;
  unavailable_guilds?: string[];
};

const path = '/admin/api/discord-access';

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      className="dc-remove"
      variant="ghost"
      size="sm"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name="close" />
    </Button>
  );
}

type RuleProps = {
  guilds: Server[];
  roleLists: Role[][];
  disabled: boolean;
  onRoleName: (server: Server, role: Role) => void;
  onRemove?: () => void;
};

function Leaf({
  rule,
  onChange,
  onRoleName,
  guilds,
  roleLists,
  onRemove,
  disabled,
}: RuleProps & { rule: Condition; onChange: (next: Condition) => void }) {
  const { t } = useTranslation();
  const index = guilds.findIndex((g) => g.ref === rule.guild_id);
  const server = guilds[index];
  const choices = new Map([...server.roles, ...roleLists[index]].map((role) => [role.id, role]));
  const roleOptions = new Map([...choices.values()].map((role) => [labelOf(role), role]));
  const current = server.roles.find((r) => r.id === rule.role_id);
  return (
    <div className="dc-leaf">
      <div className="dc-test">
        {guilds.length > 1 && (
          <Field label={t('admin.discord.server')}>
            {(props) => (
              <select
                {...props}
                value={rule.guild_id}
                title={labelOf(server)}
                onChange={(event) =>
                  onChange({ ...rule, guild_id: event.target.value, role_id: undefined })
                }
              >
                {guilds.map((g) => (
                  <option key={g.ref} value={g.ref} title={labelOf(g)}>
                    {shortLabel(g, guilds) || t('admin.discord.missingServer')}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Field label={t('admin.discord.requirement')}>
          {(props) => (
            <select
              {...props}
              value={conditionKind(rule)}
              onChange={(event) => {
                const next = event.target.value;
                const isRole = next === 'role' || next === 'excluded';
                onChange({
                  op: isRole ? 'role' : 'member',
                  guild_id: rule.guild_id,
                  role_id: isRole ? rule.role_id : undefined,
                  negate: next === 'absent' || next === 'excluded' || undefined,
                });
              }}
            >
              {Object.entries(conditionKeys).map(([value, key]) => (
                <option key={value} value={value}>
                  {t(key)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {rule.op === 'role' && (
        <div className="dc-id-pair">
          <Field label={t('admin.discord.roleId')}>
            {(props) => (
              <SuggestInput
                {...props}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                suggestions={[...roleOptions.keys()]}
                placeholder={
                  roleOptions.size ? t('admin.discord.roleSearch') : t('admin.discord.pasteId')
                }
                value={rule.role_id ?? ''}
                onChange={(value) => {
                  const selected = roleOptions.get(value);
                  onChange({ ...rule, role_id: selected?.id ?? value.trim() });
                }}
              />
            )}
          </Field>
          <Field label={t('admin.discord.roleName')}>
            {(props) => (
              <input
                {...props}
                autoComplete="off"
                disabled={!rule.role_id}
                placeholder={t('admin.discord.optional')}
                value={current?.name ?? ''}
                onChange={(event) =>
                  onRoleName(server, { id: rule.role_id!, name: event.target.value })
                }
              />
            )}
          </Field>
        </div>
      )}
      {onRemove && <Remove label={t('admin.discord.removeCondition')} onClick={onRemove} />}
    </div>
  );
}

function RuleGroup({
  rule,
  depth,
  onChange,
  onRemove,
  ...context
}: RuleProps & { rule: Group; depth: number; onChange: (next: Group) => void }) {
  const { t } = useTranslation();
  const add = (group: boolean) => {
    const next = makeCondition(context.guilds[0].ref);
    const item: Rule = group ? { op: rule.op === 'all' ? 'any' : 'all', children: [next] } : next;
    onChange({ ...rule, children: [...rule.children, item] });
  };
  return (
    <div className="dc-group">
      <div className="dc-row">
        <Segmented
          label={t('admin.discord.match')}
          value={rule.op}
          options={[
            { value: 'all', label: t('admin.discord.all') },
            { value: 'any', label: t('admin.discord.any') },
          ]}
          disabled={context.disabled}
          onChange={(op) => onChange({ ...rule, op })}
        />
        <label className="dc-negate">
          <input
            type="checkbox"
            checked={Boolean(rule.negate)}
            onChange={(event) => onChange({ ...rule, negate: event.target.checked || undefined })}
          />
          {t('admin.discord.invertGroup')}
        </label>
        {onRemove && (
          <Button size="sm" variant="ghost" className="dc-delete" onClick={onRemove}>
            {t('admin.discord.removeGroup')}
          </Button>
        )}
      </div>
      <div className="dc-branch">
        {rule.children.map((child, index) => {
          const change = (next: Rule) =>
            onChange({
              ...rule,
              children: rule.children.map((item, i) => (i === index ? next : item)),
            });
          const remove =
            rule.children.length > 1
              ? () => onChange({ ...rule, children: rule.children.filter((_, i) => i !== index) })
              : undefined;
          return (
            <div key={index} className="dc-child">
              {index > 0 && (
                <div className="dc-join">
                  {rule.op === 'all' ? t('admin.discord.and') : t('admin.discord.or')}
                </div>
              )}
              {'children' in child ? (
                <RuleGroup
                  {...context}
                  depth={depth + 1}
                  rule={child}
                  onChange={change}
                  onRemove={remove}
                />
              ) : (
                <Leaf {...context} rule={child} onChange={change} onRemove={remove} />
              )}
            </div>
          );
        })}
        <div className="dc-row">
          <Button size="sm" onClick={() => add(false)}>
            <Icon name="plus" />
            {t('admin.discord.addCondition')}
          </Button>
          {depth < 7 && (
            <Button variant="ghost" size="sm" onClick={() => add(true)}>
              <Icon name="plus" />
              {t('admin.discord.addGroup')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function BotSettings({
  draft,
  onChange,
  status,
  disabled,
}: {
  disabled: boolean;
  draft: DiscordDraft;
  status?: BotStatus;
  onChange: (next: DiscordDraft) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="dc-monitor">
      <h4>{t('admin.discord.afterLogin')}</h4>
      <p className="muted">{t('admin.discord.recheckHelp')}</p>
      <div className="dc-id-pair">
        <Field label={t('admin.discord.interval')}>
          {(props) => (
            <Affix
              {...props}
              type="number"
              unit={t('admin.discord.hours')}
              min={1}
              max={720}
              value={draft.interval_hours}
              onChange={(event) => onChange({ ...draft, interval_hours: event.target.value })}
            />
          )}
        </Field>
        <Field label={t('admin.discord.grace')}>
          {(props) => (
            <Affix
              {...props}
              type="number"
              unit={t('admin.discord.hours')}
              min={0}
              max={720}
              value={draft.grace_hours}
              onChange={(event) => onChange({ ...draft, grace_hours: event.target.value })}
            />
          )}
        </Field>
      </div>
      <Segmented
        disabled={disabled}
        label={t('admin.discord.enforcement')}
        value={draft.enforcement}
        options={[
          { value: 'observe', label: t('admin.discord.observe') },
          { value: 'enforce', label: t('admin.discord.enforce') },
        ]}
        onChange={(enforcement) => onChange({ ...draft, enforcement })}
      />
      <p className="muted">
        {draft.enforcement === 'enforce'
          ? t('admin.discord.enforceHelp')
          : t('admin.discord.observeHelp')}
      </p>
      {status?.configured === false && (
        <p className="inline-notice">{t('admin.discord.noToken')}</p>
      )}
    </div>
  );
}

export function DiscordEditor({
  draft,
  onChange,
  title,
  help,
  disabled,
  error,
}: {
  draft: DiscordDraft | null;
  onChange: (next: DiscordDraft) => void;
  title: string;
  help: string;
  disabled: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const timeContext = useDisplayTimeContext();
  const time = useDateTimeFormatter();
  const status = useQuery({
    queryKey: discordStatusKey,
    queryFn: ({ signal }) => apiFetch<BotStatus>(path, { signal }),
    refetchOnMount: 'always',
    staleTime: 30_000,
    retry: false,
  });
  const lookups = useQueries({
    queries: (draft?.guilds ?? []).map((g) => ({
      queryKey: [...discordStatusKey, g.ref, g.id],
      queryFn: () => apiFetch<BotStatus>(path + '?guild_id=' + encodeURIComponent(g.id)),
      enabled: false,
      retry: false,
    })),
  });
  if (!draft)
    return (
      <p role="alert" className="field-error">
        {t('admin.discord.unreadable')}
      </p>
    );
  const { guilds } = draft;
  const directories = lookups.map((result, index) => {
    const found = result.data?.guild;
    if (result.data?.lookup_error || !found || found.id !== guilds[index].id) return;
    return found;
  });
  const roleLists = directories.map((item) => item?.roles ?? []);
  const editGuild = (g: Server, changes: Partial<Guild>) =>
    onChange({
      ...draft,
      guilds: guilds.map((item) => (item === g ? { ...item, ...changes } : item)),
    });
  function addServer() {
    if (!draft) return;
    let ref = 0;
    while (guilds.some((g) => g.ref === String(ref))) ref++;
    onChange({ ...draft, guilds: [...guilds, makeGuild(String(ref))] });
  }
  // A name lookup may be the first request to report a Discord rate limit.
  const bot = [status, ...lookups].sort((a, b) => b.dataUpdatedAt - a.dataUpdatedAt)[0].data;
  const unavailable = (bot?.unavailable_guilds ?? []).map((id) => {
    const server = guilds.find((g) => g.id === id);
    return labelOf({ id, name: server?.name || directories.find((g) => g?.id === id)?.name || '' });
  });
  const retryAt = bot?.retry_at
    ? formatDateTime(bot.retry_at, undefined, timeContext, 'second')
    : '';
  return (
    <fieldset className="dc-editor" disabled={disabled}>
      <legend>{title}</legend>
      <p className="muted">{help}</p>
      <div className="dc-row dc-status">
        <Icon name="assistant" />
        <span>
          {status.isError
            ? t('admin.discord.statusError')
            : !bot
              ? t('admin.discord.loading')
              : !bot.configured
                ? t('admin.discord.noBot')
                : bot.connected
                  ? t('admin.discord.connected')
                  : t('admin.discord.configured')}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {t('admin.discord.refresh')}
        </Button>
      </div>
      {status.isSuccess &&
        (status.data.configured ||
          status.data.allowed + status.data.denied + status.data.unknown > 0) && (
          <div
            className="dc-stats"
            role="status"
            aria-label={t('admin.discord.currentStats')}
            aria-busy={status.isFetching}
          >
            <strong>{t('admin.discord.currentStats')}</strong>
            <dl className="dc-counts">
              {(
                [
                  [t('admin.discord.eligible'), status.data.allowed],
                  [t('admin.discord.ineligible'), status.data.denied],
                  [t('admin.discord.pending'), status.data.unknown],
                ] as const
              ).map(([label, count]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{status.isFetching ? '…' : formatCount(count).exact}</dd>
                </div>
              ))}
            </dl>
            {status.data.last_check_at > 0 && (
              <span>{t('admin.discord.checkedAt', { time: time(status.data.last_check_at) })}</span>
            )}
            {status.data.last_event_at > 0 && (
              <span>{t('admin.discord.eventAt', { time: time(status.data.last_event_at) })}</span>
            )}
          </div>
        )}
      {(retryAt || unavailable.length > 0) && (
        <Note tone="warn">
          {retryAt && <p>{t('admin.discord.retryAt', { time: retryAt })}</p>}
          {unavailable.length > 0 && (
            <>
              <p>{t('admin.discord.unavailableServers')}</p>
              {unavailable.map((server) => (
                <p key={server}>
                  <strong>{server}</strong>
                </p>
              ))}
            </>
          )}
        </Note>
      )}
      {guilds.map((server, index) => {
        const info = directories[index];
        const result = lookups[index];
        const referenced = usesGuild(draft.rule, server.ref);
        return (
          <div className="dc-server" key={server.ref}>
            <div className="dc-server-grid">
              <Field label={t('admin.discord.serverID')}>
                {(props) => (
                  <input
                    {...props}
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="numeric"
                    placeholder={t('admin.discord.pasteId')}
                    value={server.id}
                    onChange={(event) => editGuild(server, { id: event.target.value.trim() })}
                  />
                )}
              </Field>
              <Field label={t('admin.discord.serverName')}>
                {(props) => (
                  <input
                    {...props}
                    autoComplete="off"
                    placeholder={t('admin.discord.optional')}
                    value={server.name}
                    onChange={(event) => editGuild(server, { name: event.target.value })}
                  />
                )}
              </Field>
              <Field label={t('admin.discord.mode')}>
                {(props) => (
                  <select
                    {...props}
                    value={server.mode}
                    onChange={(event) =>
                      editGuild(server, { mode: event.target.value as Guild['mode'] })
                    }
                  >
                    {Object.entries(modeKeys).map(([value, key]) => (
                      <option key={value} value={value}>
                        {t(key)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            {(!referenced || bot?.configured || server.mode === 'events') && (
              <div className="dc-row">
                {bot?.configured && (
                  <Button
                    size="sm"
                    disabled={!server.id || result.isFetching}
                    onClick={() => void result.refetch()}
                  >
                    {result.isFetching ? t('admin.discord.loading') : t('admin.discord.lookUp')}
                  </Button>
                )}
                {result.isError || result.data?.lookup_error ? (
                  <span className="muted">{t('admin.discord.lookupError')}</span>
                ) : info ? (
                  <>
                    <span>
                      {t('admin.discord.found', {
                        server: info.name,
                        count: info.roles?.length ?? 0,
                      })}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        editGuild(server, {
                          name: info.name,
                          roles: [
                            ...new Map(
                              [
                                ...server.roles,
                                ...selectedRoles(draft.rule, server.ref, roleLists[index]),
                              ].map((role) => [role.id, role]),
                            ).values(),
                          ],
                        })
                      }
                    >
                      {t('admin.discord.useNames')}
                    </Button>
                  </>
                ) : null}
                {server.mode === 'events' && (
                  <span className="muted">{t('admin.discord.eventsHelp')}</span>
                )}
                {!referenced && (
                  <>
                    <span className="muted">{t('admin.discord.unused')}</span>
                    <Button
                      size="sm"
                      className="dc-delete"
                      variant="ghost"
                      onClick={() =>
                        onChange({ ...draft, guilds: guilds.filter((g) => g !== server) })
                      }
                    >
                      {t('admin.discord.removeServer')}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      {guilds.length < 16 && (
        <Button size="sm" onClick={addServer}>
          <Icon name="plus" />
          {t('admin.discord.addServer')}
        </Button>
      )}

      <h4>{t('admin.discord.rules')}</h4>
      <RuleGroup
        rule={draft.rule}
        depth={1}
        guilds={guilds}
        roleLists={roleLists}
        disabled={disabled}
        onRoleName={(g, role) =>
          editGuild(g, { roles: [...g.roles.filter((r) => r.id !== role.id), role] })
        }
        onChange={(rule) => {
          const updated = guilds.map((g, index) => {
            const roles = new Map(
              [...selectedRoles(rule, g.ref, roleLists[index]), ...g.roles].map((role) => [
                role.id,
                role,
              ]),
            );
            return { ...g, roles: [...roles.values()] };
          });
          onChange({ ...draft, guilds: updated, rule });
        }}
      />
      <div className="dc-preview">
        <strong>{t('admin.discord.preview')}</strong>
        <span>
          {guilds.length === 1 && !guilds[0].id && !error
            ? t('admin.discord.unconfigured')
            : rulePreview(draft, t)}
        </span>
      </div>
      {needsBot(draft) && (
        <BotSettings draft={draft} onChange={onChange} status={bot} disabled={disabled} />
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
