import type { TFunction } from 'i18next';

export const discordKey = 'discord_access_rules';
export const discordStatusKey = ['admin', 'discord-access'] as const;

export type Role = { id: string; name: string };
export type Guild = {
  id: string;
  name: string;
  mode: 'login' | 'query' | 'events';
  roles: Role[];
};
export type Condition = {
  op: 'member' | 'role';
  guild_id: string;
  role_id?: string;
  negate?: boolean;
};
export type Group = { op: 'all' | 'any'; children: Rule[]; negate?: boolean };
export type Rule = Condition | Group;
interface Policy {
  guilds: Guild[];
  rule: Rule;
  interval_hours: number;
  grace_hours: number;
  enforcement: 'observe' | 'enforce';
}

// Keep server references stable through edits, even while two IDs are both blank.
export type Server = Guild & { ref: string };
export type DiscordDraft = Omit<Policy, 'guilds' | 'rule' | 'interval_hours' | 'grace_hours'> & {
  guilds: Server[];
  rule: Group;
  interval_hours: string;
  grace_hours: string;
};

export const makeGuild = (ref: string): Server => ({
  ref,
  id: '',
  name: '',
  mode: 'login',
  roles: [],
});
export const makeCondition = (ref: string): Condition => ({
  op: 'role',
  guild_id: ref,
  role_id: '',
});

function transform(rule: Rule, leaf: (condition: Condition) => Condition): Rule {
  if ('children' in rule)
    return { ...rule, children: rule.children.map((item) => transform(item, leaf)) };
  return leaf(rule);
}

export function readDiscordDraft(raw: string): DiscordDraft | null {
  if (!raw)
    return {
      guilds: [makeGuild('0')],
      rule: { op: 'all', children: [makeCondition('0')] },
      interval_hours: '24',
      grace_hours: '6',
      enforcement: 'observe',
    };
  try {
    const policy = JSON.parse(raw) as Policy;
    const guilds = policy.guilds.map((guild, index) => ({
      ...guild,
      name: guild.name ?? '',
      roles: guild.roles ?? [],
      mode: guild.mode || 'login',
      ref: String(index),
    }));
    const rule = transform(policy.rule, (leaf) => {
      const guild = guilds.find((g) => g.id === leaf.guild_id);
      if (!guild || (leaf.op !== 'member' && leaf.op !== 'role'))
        throw new Error('Invalid condition');
      return { ...leaf, guild_id: guild.ref };
    });
    return {
      guilds,
      rule: 'children' in rule ? rule : { op: 'all', children: [rule] },
      interval_hours: String(policy.interval_hours || 24),
      grace_hours: String(policy.grace_hours ?? 6),
      enforcement: policy.enforcement || 'observe',
    };
  } catch {
    return null;
  }
}

// Keep the editable catalogue while drafting. A saved rule only needs labels for
// selected roles, never every role returned by the bot.
export function selectedRoles(rule: Rule, ref: string, source: Role[]): Role[] {
  const ids = new Set<string>();
  function visit(node: Rule) {
    if ('children' in node) node.children.forEach(visit);
    else if (node.guild_id === ref && node.op === 'role' && node.role_id) ids.add(node.role_id);
  }
  visit(rule);
  return source.filter((item) => ids.has(item.id));
}

export function serializeDiscord(draft: DiscordDraft): string {
  const guilds = draft.guilds.map(({ ref, id, name, mode, roles }) => ({
    id,
    name,
    mode,
    roles: selectedRoles(draft.rule, ref, roles),
  }));
  const rule = transform(draft.rule, (leaf) => {
    const guild = guilds[draft.guilds.findIndex((g) => g.ref === leaf.guild_id)];
    if (
      leaf.op === 'role' &&
      leaf.role_id &&
      !guild.roles.some((role) => role.id === leaf.role_id)
    ) {
      guild.roles.push({ id: leaf.role_id, name: '' });
    }
    return { ...leaf, guild_id: guild.id };
  });
  return JSON.stringify({
    guilds,
    rule,
    interval_hours: needsBot(draft) ? Number(draft.interval_hours) : 24,
    grace_hours: needsBot(draft) ? Number(draft.grace_hours) : 6,
    enforcement: draft.enforcement,
  } satisfies Policy);
}

export function usesGuild(rule: Rule, ref: string): boolean {
  return 'children' in rule
    ? rule.children.some((child) => usesGuild(child, ref))
    : rule.guild_id === ref;
}

export function needsBot(draft: DiscordDraft): boolean {
  return draft.guilds.some((g) => g.mode !== 'login' && usesGuild(draft.rule, g.ref));
}

export function clearsDiscordChecks(before: string, after: string): boolean {
  const saved = readDiscordDraft(before);
  const proposed = readDiscordDraft(after);
  return Boolean(saved && proposed && needsBot(saved) && !needsBot(proposed));
}

function acceptsOutsider(rule: Rule): boolean {
  if (!('children' in rule)) return Boolean(rule.negate);
  const matches =
    rule.op === 'any' ? rule.children.some(acceptsOutsider) : rule.children.every(acceptsOutsider);
  return rule.negate ? !matches : matches;
}

export function discordDraftError(draft: DiscordDraft, t: TFunction): string | null {
  const ids = draft.guilds.map((g) => g.id);
  if (ids.some((id) => !id)) return t('admin.discord.missingServer');
  if (new Set(ids).size !== ids.length) return t('admin.discord.duplicateServer');
  let count = 0;
  const identifierTooLong = (id: string) => new TextEncoder().encode(id).byteLength > 128;
  let invalidID = ids.some(identifierTooLong);
  function incomplete(node: Rule): boolean {
    count++;
    if ('role_id' in node && node.role_id && identifierTooLong(node.role_id)) invalidID = true;
    return 'children' in node
      ? !node.children.length || node.children.some(incomplete)
      : node.op === 'role' && !node.role_id;
  }
  if (incomplete(draft.rule)) return t('admin.discord.incomplete');
  if (invalidID) return t('admin.discord.idTooLong');
  if (count > 256) return t('admin.discord.tooManyConditions');
  if (
    draft.guilds.some(
      (g) =>
        [...g.name].length > 256 ||
        selectedRoles(draft.rule, g.ref, g.roles).some((r) => [...(r.name ?? '')].length > 256),
    )
  )
    return t('admin.discord.nameTooLong');
  if (acceptsOutsider(draft.rule)) return t('admin.discord.outsider');
  if (needsBot(draft)) {
    const interval = Number(draft.interval_hours);
    const grace = Number(draft.grace_hours);
    if (!Number.isInteger(interval) || interval < 1 || interval > 720)
      return t('admin.discord.badInterval');
    if (!draft.grace_hours || !Number.isInteger(grace) || grace < 0 || grace > 720)
      return t('admin.discord.badGrace');
  }
  return null;
}

export const modeKeys = {
  login: 'admin.discord.login',
  query: 'admin.discord.query',
  events: 'admin.discord.events',
} as const;

export const conditionKeys = {
  member: 'admin.discord.member',
  absent: 'admin.discord.absent',
  role: 'admin.discord.role',
  excluded: 'admin.discord.excluded',
} as const;

export function conditionKind(rule: Condition) {
  if (rule.op === 'member') return rule.negate ? 'absent' : 'member';
  return rule.negate ? 'excluded' : 'role';
}

export function labelOf(item: Role) {
  return item.name ? `${item.name} · ${item.id}` : item.id;
}

export function shortLabel(item: Role, others: Role[]): string {
  if (!item.name) return item.id;
  return others.some((other) => other !== item && other.name === item.name)
    ? labelOf(item)
    : item.name;
}

export function rulePreview(draft: DiscordDraft, t: TFunction): string {
  function describe(rule: Rule): string {
    if ('children' in rule) {
      const join = rule.op === 'all' ? t('admin.discord.and') : t('admin.discord.or');
      const terms = rule.children.map(describe).join(` ${join} `);
      const text =
        rule.children.length > 1 && (rule !== draft.rule || rule.negate) ? `(${terms})` : terms;
      return rule.negate ? t('admin.discord.invert', { rule: text }) : text;
    }
    const guild = draft.guilds.find((g) => g.ref === rule.guild_id)!;
    const action = t(conditionKeys[conditionKind(rule)]);
    const server = shortLabel(guild, draft.guilds) || t('admin.discord.server');
    if (rule.op === 'member') return t('admin.discord.previewMember', { action, server });
    const role = guild.roles.find((r) => r.id === rule.role_id);
    return t('admin.discord.previewRole', {
      action,
      server,
      role: (role && shortLabel(role, guild.roles)) || rule.role_id || t('admin.discord.roleId'),
    });
  }
  return describe(draft.rule);
}

export function discordSummary(raw: string, t: TFunction): string {
  if (!raw) return t('admin.discord.unconfigured');
  const draft = readDiscordDraft(raw);
  if (!draft) return t('admin.discord.unreadable');
  const lines = [
    rulePreview(draft, t),
    '',
    ...draft.guilds.flatMap((g) => [
      `${shortLabel(g, draft.guilds)} · ${t(modeKeys[g.mode])}`,
      ...(g.name ? [`  ${t('admin.discord.serverID')} · ${g.id}`] : []),
      ...g.roles.filter((r) => r.name).map((r) => `  ${labelOf(r)}`),
    ]),
  ];
  if (needsBot(draft))
    lines.push(
      t('admin.discord.reviewTimes', {
        stage:
          draft.enforcement === 'enforce' ? t('admin.discord.enforce') : t('admin.discord.observe'),
        interval: draft.interval_hours,
        grace: draft.grace_hours,
      }),
    );
  return lines.join('\n');
}
