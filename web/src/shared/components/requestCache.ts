import type { RequestAdaptationDraft } from './RequestAdaptationEditor';

export type CacheScope = 'endpoint' | 'personal-model' | 'charity-model' | 'binding';
type Mode = 'inherit' | 'replace';
type Mapping = 'supported' | 'unsupported' | 'unknown' | 'inactive';

interface CachePartitions {
  defaults_mode: Mode;
  forced_mode: Mode;
  native_mode: Mode;
  has_default: boolean;
  has_forced: boolean;
  has_native: boolean;
  excluded: boolean;
  other_defaults: number;
}
interface CacheTarget {
  binding: number;
  position: number;
  upstream_model: string;
  connector: string;
  model?: string;
  endpoint_id?: string;
  endpoint_default?: '5m' | '1h' | 'custom' | 'protected';
  mapping: Mapping;
  related: CachePartitions;
}
export interface CacheImpact {
  targets: CacheTarget[];
  limited?: boolean;
  truncated?: boolean;
}

function isMode(value: unknown) {
  return value === 'inherit' || value === 'replace';
}
function validTarget(value: unknown): value is CacheTarget {
  if (!value || typeof value !== 'object') return false;
  const t = value as CacheTarget;
  const p = t.related;
  return (
    Number.isSafeInteger(t.binding) &&
    t.binding > 0 &&
    Number.isSafeInteger(t.position) &&
    t.position > 0 &&
    typeof t.upstream_model === 'string' &&
    !!t.upstream_model &&
    typeof t.connector === 'string' &&
    (t.model === undefined || typeof t.model === 'string') &&
    (t.endpoint_id === undefined ||
      (typeof t.endpoint_id === 'string' && /^[1-9]\d{0,18}$/.test(t.endpoint_id))) &&
    (t.endpoint_default === undefined ||
      (!!t.endpoint_id && ['5m', '1h', 'custom', 'protected'].includes(t.endpoint_default))) &&
    ['supported', 'unsupported', 'unknown', 'inactive'].includes(t.mapping) &&
    !!p &&
    [p.defaults_mode, p.forced_mode, p.native_mode].every(isMode) &&
    [p.has_default, p.has_forced, p.has_native, p.excluded].every((x) => typeof x === 'boolean') &&
    Number.isSafeInteger(p.other_defaults) &&
    p.other_defaults >= 0
  );
}

// The impact panel is optional. Older projections, receipts and unavailable
// related settings must leave the rest of the form usable.
export function readCacheImpact(value: unknown): CacheImpact | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as CacheImpact;
  if (
    Array.isArray(v.targets) &&
    v.targets.length <= 256 &&
    v.targets.every(validTarget) &&
    (v.limited === undefined || typeof v.limited === 'boolean') &&
    (v.truncated === undefined || typeof v.truncated === 'boolean')
  )
    return v;
}

export function cacheTTL(raw: string | undefined): '5m' | '1h' | undefined {
  if (raw === undefined) return;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const marker = value as Record<string, unknown>;
    if (marker.type !== 'ephemeral' || Object.keys(marker).some((k) => k !== 'type' && k !== 'ttl'))
      return;
    if (marker.ttl === undefined || marker.ttl === '5m') return '5m';
    if (marker.ttl === '1h') return '1h';
  } catch {
    return;
  }
}

const cachePath = (name: string) =>
  name.trim() === '/cache_control' || name.trim().startsWith('/cache_control/');
function cacheValues(section: RequestAdaptationDraft['body_defaults']) {
  return section.rows.filter((row) => cachePath(row.name) && row.action !== 'clear');
}
function hasNative(draft: RequestAdaptationDraft) {
  return draft.native_extension_paths.text.split(/\r?\n/).some(cachePath);
}

export function cacheChanges(draft: RequestAdaptationDraft) {
  const defaults = draft.body_defaults;
  return defaults.mode === 'inherit'
    ? 'inherit'
    : JSON.stringify(
        cacheValues(defaults).map((r) => [
          r.name,
          cacheTTL(r.value) ?? (r.action === 'keep' ? null : r.value),
        ]),
      );
}

export function assessCache(
  scope: CacheScope,
  draft: RequestAdaptationDraft,
  impact: CacheImpact | undefined,
) {
  const child = scope === 'binding' || scope === 'personal-model';
  const defaults = draft.body_defaults;
  const localDefault = cacheValues(defaults).length > 0;
  const localForced = cacheValues(draft.body_forced).length > 0;
  const localNative = hasNative(draft);
  const excluded = draft.excluded.split(/\r?\n/).some((s) => s.trim() === 'cache_control');
  const rows = (impact?.targets ?? []).map((target) => {
    const other = target.related;
    const fromOther = (mode: Mode, related: Mode) =>
      child ? mode === 'inherit' : related === 'replace';
    const inherited = fromOther(defaults.mode, other.defaults_mode);
    const enabled = inherited ? other.has_default : localDefault;
    const forced = fromOther(draft.body_forced.mode, other.forced_mode)
      ? other.has_forced
      : localForced;
    const native = fromOther(draft.native_extension_paths.mode, other.native_mode)
      ? other.has_native
      : localNative;
    const manual =
      scope === 'endpoint' ? other.excluded : scope === 'personal-model' ? excluded : false;
    const status: Mapping | 'forced' | 'native' | 'excluded' | 'independent' =
      target.mapping === 'inactive'
        ? 'inactive'
        : forced
          ? 'forced'
          : native
            ? 'native'
            : manual
              ? 'excluded'
              : !child && inherited
                ? 'independent'
                : target.mapping;
    const own = child || !inherited;
    const applies = enabled && own && status !== 'inactive' && !forced && !native && !manual;
    const source: CacheScope = inherited
      ? (
          {
            endpoint: 'personal-model',
            'personal-model': 'endpoint',
            'charity-model': 'binding',
            binding: 'charity-model',
          } as const
        )[scope]
      : scope;
    return { target, source, status, enabled, applies, own };
  });
  const affected = rows.filter((row) => row.applies);
  const skipped = affected.filter((row) => row.status === 'unsupported');
  const allSkipped =
    skipped.length > 0 &&
    !impact?.limited &&
    !impact?.truncated &&
    rows.every((row) => row.status === 'inactive' || (row.applies && row.status === 'unsupported'));
  return {
    rows,
    skipped: skipped.length,
    allSkipped,
    child,
    enables: defaults.mode === 'replace' ? localDefault : rows.some((row) => row.enabled),
    empty:
      child && defaults.mode === 'replace' && !defaults.rows.some((row) => row.action !== 'clear'),
    removed:
      defaults.mode === 'replace' &&
      defaults.rows.some((row) => row.existing && cachePath(row.name) && row.action === 'clear'),
    otherDefaults: rows.some((row) => row.target.related.other_defaults > 0),
    limited: Boolean(impact?.limited),
    truncated: Boolean(impact?.truncated),
    available: !!impact,
  };
}
export type CacheAssessment = ReturnType<typeof assessCache>;
