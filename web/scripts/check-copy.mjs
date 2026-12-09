import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import dynamicCopyKeys from './copy-dynamic-keys.mjs';
import { nativeLakeCopyKeys } from '../lake-notes-copy.ts';

const webRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const catalogPairs = [
  ['common', 'src/shared/i18n/common/en.json', 'src/shared/i18n/common/zh.json'],
  ['user', 'src/user/i18n/en.json', 'src/user/i18n/zh.json'],
  ['admin', 'src/admin/i18n/en.json', 'src/admin/i18n/zh.json'],
];

const requiredNavigationKeys = new Map([
  ['user', ['user.report.nav', 'user.announcements.nav']],
  ['common', ['management.users.nav', 'management.announcements.nav']],
  ['admin', ['admin.activities.nav', 'admin.reports.nav', 'admin.mainstreamChannels.nav']],
]);

function flatten(value, prefix = '', result = new Map()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Catalog branch ${prefix || '<root>'} must be an object.`);
  }
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      flatten(child, path, result);
      continue;
    }
    if (typeof child !== 'string') {
      throw new Error(`Catalog leaf ${path} must be a string.`);
    }
    result.set(path, child);
  }
  return result;
}

function placeholders(value) {
  return [...value.matchAll(/{{\s*([A-Za-z][A-Za-z0-9_]*)\s*}}/g)].map((match) => match[1]).sort();
}

export function validateJSONSource(path, source) {
  if (source.includes('\r')) throw new Error(`${path} must use LF line endings.`);
  const tree = ts.parseJsonText(path, source);
  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set();
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const key = property.name.text;
        if (seen.has(key)) throw new Error(`${path} contains duplicate JSON key ${key}.`);
        seen.add(key);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

export function registeredCopyReferences(path, source, availableKeys, knownAliases = new Set()) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const variables = new Map();
  const references = [];
  const unwrap = (node) => {
    while (
      node &&
      (ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isParenthesizedExpression(node))
    )
      node = node.expression;
    return node;
  };
  function collect(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      variables.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  }
  collect(tree);
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'useRegisteredCopy'
    ) {
      let registry = unwrap(node.arguments[0]);
      if (registry && ts.isIdentifier(registry)) registry = unwrap(variables.get(registry.text));
      if (!registry || !ts.isObjectLiteralExpression(registry))
        throw new Error(`${path}: registered copy must use a closed literal alias map.`);
      const aliases = new Set();
      for (const property of registry.properties) {
        if (
          !ts.isPropertyAssignment(property) ||
          !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
          !ts.isStringLiteral(property.initializer)
        )
          throw new Error(`${path}: copy aliases must point directly to root JSON keys.`);
        const alias = property.name.text;
        if (aliases.has(alias)) throw new Error(`${path}: duplicate copy alias ${alias}.`);
        aliases.add(alias);
        knownAliases.add(alias);
        const key = property.initializer.text;
        if (!availableKeys.has(key))
          throw new Error(`${path}: copy alias references missing root key ${key}.`);
        references.push(key);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return references;
}

// A component may use a closed local copy registry and global translations.
// Resolve hook aliases by lexical scope so one does not hide the other.
export function translationCopyReferences(path, source) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const references = [];
  function staticChoices(node) {
    if (!node) return [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return staticChoices(node.expression);
    if (ts.isConditionalExpression(node))
      return [...staticChoices(node.whenTrue), ...staticChoices(node.whenFalse)];
    return [];
  }
  function visit(node, inherited) {
    const scoped = ts.isSourceFile(node) || ts.isBlock(node) || ts.isFunctionLike(node);
    const bindings = scoped ? new Map(inherited) : inherited;
    if (ts.isFunctionLike(node)) {
      for (const parameter of node.parameters ?? [])
        if (ts.isIdentifier(parameter.name)) bindings.set(parameter.name.text, false);
    }
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) bindings.set(node.name.text, false);
      if (ts.isObjectBindingPattern(node.name)) {
        const initializer = node.initializer;
        const globalHook =
          initializer &&
          ts.isCallExpression(initializer) &&
          ts.isIdentifier(initializer.expression) &&
          initializer.expression.text === 'useTranslation';
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const property = element.propertyName ?? element.name;
          bindings.set(element.name.text, Boolean(globalHook && property.text === 't'));
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      bindings.get(node.expression.text)
    )
      references.push(...staticChoices(node.arguments[0]));
    ts.forEachChild(node, (child) => visit(child, bindings));
  }
  visit(tree, new Map());
  return references;
}

// Resolve only the closed permission catalogs used by the permission editor.
// Every resulting leaf is still checked against both language catalogs.
export function stewardPermissionCopyReferences(policySource, editorSource) {
  const tree = ts.createSourceFile(
    'stewardPermissions.ts',
    policySource,
    ts.ScriptTarget.Latest,
    true,
  );
  const constants = new Map();
  function collect(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  }
  collect(tree);
  function literal(name, array = false) {
    let node = constants.get(name);
    while (
      node &&
      (ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isParenthesizedExpression(node))
    )
      node = node.expression;
    if (array && node && ts.isArrayLiteralExpression(node)) {
      if (!node.elements.every(ts.isStringLiteral))
        throw new Error(name + ' must contain literal scope names.');
      return node.elements.map((element) => element.text);
    }
    if (!array && node && ts.isObjectLiteralExpression(node)) {
      return node.properties.map((property) => {
        if (
          !ts.isPropertyAssignment(property) ||
          !(ts.isStringLiteral(property.name) || ts.isIdentifier(property.name))
        )
          throw new Error(name + ' must contain closed literal properties.');
        return property.name.text;
      });
    }
    throw new Error(name + ' must be a closed literal catalog.');
  }
  const editor = stripComments(editorSource);
  const references = [];
  if (editor.includes('management.permissions.labels.' + '${copyKey(key)}'))
    references.push(
      ...literal('STEWARD_PERMISSION_DEFAULTS').map(
        (key) => 'management.permissions.labels.' + key.replaceAll('.', '_'),
      ),
    );
  if (editor.includes('management.permissions.limits.' + '${copyKey(key)}'))
    references.push(
      ...literal('STEWARD_LIMIT_MAXIMUMS').map(
        (key) => 'management.permissions.limits.' + key.replaceAll('.', '_'),
      ),
    );
  for (const leaf of ['label', 'description']) {
    if (
      editor.includes('management.permissions.scope.' + '${scope}.' + leaf) ||
      editor.includes('management.permissions.scope.' + '${donationScope}.' + leaf)
    )
      references.push(
        ...literal('DONATION_SCOPES', true).map(
          (scope) => 'management.permissions.scope.' + scope + '.' + leaf,
        ),
      );
  }
  return references;
}

function sameValues(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function visibleValueChecks(catalog, language, entries) {
  const technicalCopyPrefixes = ['user.personalAutomation.', 'user.debug.'];
  const userTerminology =
    language === 'zh'
      ? /平台模型|CallerKey|透传|假流式|假非流|扁平化|JSON Pointer|RFC 6901/u
      : /platform model|CallerKey|passthrough|flatten|JSON Pointer/iu;
  const forbidden = /model_fetch_failed|default_locale|_milli/i;
  const userJargon = language === 'zh' ? /权威|门禁/u : /\bauthoritative\b|\bauthority gate\b/iu;
  for (const [key, value] of entries) {
    const visibleText = value.replace(/[{][{][^}]*[}][}]/gu, '');
    if (forbidden.test(value)) {
      throw new Error(`${catalog}/${language} ${key} exposes a forbidden internal identifier.`);
    }
    if (language === 'en') {
      const withoutReservedPrefix = value.replaceAll('[公益]', '');
      const nativeLanguageName = key.endsWith('.zh') && value === '中文';
      if (!nativeLanguageName && /[\u3400-\u9fff]/u.test(withoutReservedPrefix)) {
        throw new Error(`${catalog}/en ${key} contains unexpected Chinese copy.`);
      }
    }
    if (
      catalog === 'user' &&
      !key.startsWith('user.legal.') &&
      !technicalCopyPrefixes.some((prefix) => key.startsWith(prefix)) &&
      (userTerminology.test(visibleText) ||
        (language === 'zh' && visibleText.includes('store=false') && !key.endsWith('storeHelp')))
    ) {
      throw new Error(`${catalog}/${language} ${key} exposes user-facing technical terminology.`);
    }
    if (catalog === 'user' && /milli-credits?|毫积分/i.test(value)) {
      throw new Error(`${catalog}/${language} ${key} exposes an internal accounting unit.`);
    }
    if (catalog !== 'admin' && userJargon.test(value)) {
      throw new Error(`${catalog}/${language} ${key} exposes internal status jargon.`);
    }
  }
}

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await sourceFiles(path)));
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\.(?:ts|tsx)$/.test(entry.name))
      result.push(path);
  }
  return result;
}

// The reverse gate needs to inspect source literals without treating comments
// as usage. This intentionally remains a small lexer: it only recognizes
// comments and quoted strings/templates, and does not attempt to parse TS.
function stripComments(source) {
  const chars = [...source];
  let state = 'code';
  let quote = '';
  for (let index = 0; index < chars.length; index += 1) {
    const current = chars[index];
    const next = chars[index + 1];
    if (state === 'line-comment') {
      if (current === '\n' || current === '\r') state = 'code';
      else chars[index] = ' ';
      continue;
    }
    if (state === 'block-comment') {
      if (current === '*' && next === '/') {
        chars[index] = ' ';
        chars[index + 1] = ' ';
        index += 1;
        state = 'code';
      } else if (current !== '\n' && current !== '\r') {
        chars[index] = ' ';
      }
      continue;
    }
    if (state === 'string') {
      if (current === '\\') {
        index += 1;
        continue;
      }
      if (current === quote) state = 'code';
      continue;
    }
    if (current === '/' && next === '/') {
      chars[index] = ' ';
      chars[index + 1] = ' ';
      index += 1;
      state = 'line-comment';
    } else if (current === '/' && next === '*') {
      chars[index] = ' ';
      chars[index + 1] = ' ';
      index += 1;
      state = 'block-comment';
    } else if (current === "'" || current === '"' || current === '`') {
      state = 'string';
      quote = current;
    }
  }
  return chars.join('');
}

function stringLiteralValues(source) {
  const values = [];
  const sourceFile = ts.createSourceFile(
    'copy-check.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      values.push(node.text);
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return values;
}

const exactCatalogKeyPattern = /^[A-Za-z0-9_.-]+$/;
const dynamicEvidencePattern =
  /\$\{|\[[A-Za-z_$][\w$]*\]|\b(?:charityCopyKey|charityStatusKey|charityStateKey|reviewerRoleKey|sourceTypeKey|tokenPriceCopyKey)\s*\(/;
const tokenPriceLeaves = new Set([
  'uncached_user_price_milli',
  'cache_write_user_price_milli',
  'cache_read_user_price_milli',
  'output_user_price_milli',
  'uncached_donor_reward_milli',
  'cache_write_donor_reward_milli',
  'cache_read_donor_reward_milli',
  'output_donor_reward_milli',
]);
const donationStatuses = new Set(['pending', 'approved', 'rejected', 'deleted', 'expired']);

function dynamicAnchorKeyError(catalog, key, anchor) {
  const catalogPrefixes = {
    common: ['common.', 'logs.'],
    user: ['user.', 'games.'],
    admin: ['admin.'],
  };
  if (!(catalogPrefixes[catalog] ?? []).some((prefix) => key.startsWith(prefix))) {
    return `dynamic copy manifest key is outside the ${catalog} catalog namespace: ${key}`;
  }

  const template = anchor.match(/`([^`]*)`/u)?.[1] ?? anchor;
  const interpolationIndex = template.indexOf('${');
  if (interpolationIndex >= 0) {
    const prefix = template.slice(0, interpolationIndex);
    if (prefix && !key.startsWith(prefix)) {
      return `dynamic copy manifest key does not match anchor prefix ${prefix}: ${key}`;
    }
  }

  const helper = anchor.match(
    /\b(charityCopyKey|charityStatusKey|charityStateKey|reviewerRoleKey|sourceTypeKey|tokenPriceCopyKey)\b/u,
  )?.[1];
  if (!helper) return null;
  if (
    helper === 'charityCopyKey' ||
    helper === 'charityStatusKey' ||
    helper === 'tokenPriceCopyKey'
  ) {
    const rolePrefix =
      catalog === 'admin' ? 'admin.charity.' : catalog === 'user' ? 'user.steward.' : null;
    if (!rolePrefix || !key.startsWith(rolePrefix))
      return `dynamic copy manifest role helper does not match catalog ${catalog}: ${key}`;
    if (helper === 'charityStatusKey') {
      const suffix = key.slice(`${rolePrefix}status.`.length);
      if (!key.startsWith(`${rolePrefix}status.`) || !donationStatuses.has(suffix)) {
        return `dynamic copy manifest status helper has an invalid status leaf: ${key}`;
      }
    } else if (helper === 'tokenPriceCopyKey') {
      if (!tokenPriceLeaves.has(key.slice(rolePrefix.length))) {
        return `dynamic copy manifest token-price helper has an invalid leaf: ${key}`;
      }
    } else {
      const staticField = anchor.match(/,\s*'([^']+)'\s*\)/u)?.[1];
      if (staticField && key !== `${rolePrefix}${staticField}`) {
        return `dynamic copy manifest helper field does not match anchor: ${key}`;
      }
      if (anchor.includes("decision === 'approve'")) {
        if (!['approve', 'reject'].includes(key.slice(rolePrefix.length))) {
          return `dynamic copy manifest decision helper has an invalid leaf: ${key}`;
        }
      }
      if (anchor.includes('model.enabled')) {
        if (!['enabled', 'disabled'].includes(key.slice(rolePrefix.length))) {
          return `dynamic copy manifest enabled helper has an invalid leaf: ${key}`;
        }
      }
    }
  } else if (helper === 'charityStateKey') {
    if (
      !/^common\.operations\.charity\.charityState\.(pending|available|disabled|suspended|exhausted|expired|ended)$/u.test(
        key,
      )
    ) {
      return `dynamic copy manifest charity-state helper has an invalid leaf: ${key}`;
    }
  } else if (helper === 'reviewerRoleKey') {
    if (!/^common\.operations\.charity\.role\.(admin|steward)$/u.test(key)) {
      return `dynamic copy manifest reviewer-role helper has an invalid leaf: ${key}`;
    }
  } else if (helper === 'sourceTypeKey') {
    if (!/^common\.operations\.charity\.sourceType\.(automatic|manual)$/u.test(key)) {
      return `dynamic copy manifest source-type helper has an invalid leaf: ${key}`;
    }
  }
  return null;
}

function normalizedSourcePath(source) {
  return source.replaceAll('\\', '/');
}

function rememberFailure(failures, error) {
  failures.push(error instanceof Error ? error.message : String(error));
}

const availableKeys = new Set();
const catalogsByName = new Map();
const failures = [];

for (const [name, enPath, zhPath] of catalogPairs) {
  let en;
  let zh;
  try {
    const [enSource, zhSource] = await Promise.all([
      readFile(resolve(webRoot, enPath), 'utf8'),
      readFile(resolve(webRoot, zhPath), 'utf8'),
    ]);
    validateJSONSource(enPath, enSource);
    validateJSONSource(zhPath, zhSource);
    en = flatten(JSON.parse(enSource));
    zh = flatten(JSON.parse(zhSource));
  } catch (error) {
    rememberFailure(failures, `${name}: unable to read/flatten catalogs: ${error.message}`);
    continue;
  }
  catalogsByName.set(name, en);
  for (const key of en.keys()) availableKeys.add(key);
  const enKeys = [...en.keys()].sort();
  const zhKeys = [...zh.keys()].sort();
  if (!sameValues(enKeys, zhKeys)) {
    const enOnly = enKeys.filter((key) => !zh.has(key));
    const zhOnly = zhKeys.filter((key) => !en.has(key));
    rememberFailure(
      failures,
      `${name} catalog key mismatch; en-only=${enOnly.join(',') || '-'}; zh-only=${zhOnly.join(',') || '-'}.`,
    );
  }
  for (const key of enKeys) {
    if (!zh.has(key)) continue;
    const enPlaceholders = placeholders(en.get(key));
    const zhPlaceholders = placeholders(zh.get(key));
    if (!sameValues(enPlaceholders, zhPlaceholders)) {
      rememberFailure(
        failures,
        `${name} ${key} placeholder mismatch; en=${enPlaceholders.join(',')}; zh=${zhPlaceholders.join(',')}.`,
      );
    }
  }
  for (const key of requiredNavigationKeys.get(name) ?? []) {
    if (!en.has(key) || !zh.has(key))
      rememberFailure(failures, `${name} catalog is missing required navigation key ${key}.`);
  }
  // This deliberately scans visible catalog values only. Wire/schema property
  // names are validated by their own strict DTO tests and are not UI copy.
  try {
    visibleValueChecks(name, 'en', en);
    visibleValueChecks(name, 'zh', zh);
  } catch (error) {
    rememberFailure(failures, error);
  }
  process.stdout.write(`${name}: ${en.size} bilingual leaves\n`);
}

const keyPatterns = [
  /\bt\(\s*(['"])([A-Za-z0-9_.-]+)\1/g,
  /\bi18nKey\s*=\s*(['"])([A-Za-z0-9_.-]+)\1/g,
  /\b(?:fallbackLabelKey|labelKey)\s*:\s*(['"])([A-Za-z0-9_.-]+)\1/g,
];
const files = await sourceFiles(resolve(webRoot, 'src'));
const sourceTextByRelativePath = new Map();
for (const file of files) {
  sourceTextByRelativePath.set(
    normalizedSourcePath(file.slice(webRoot.length + 1)),
    await readFile(file, 'utf8'),
  );
}

for (const [relativePath, source] of sourceTextByRelativePath) {
  if (!relativePath.startsWith('src/user/')) continue;
  for (const value of stringLiteralValues(source)) {
    // Internal state-machine event name; it is never rendered as copy.
    if (value === 'authoritative') continue;
    // A boss boasting about its own leaderboard is character dialogue.
    if (
      relativePath === 'src/user/games/bluewhale/harbor/content.ts' &&
      value === '「本权威榜单由本人独家赞助——榜首当然也是本人！」刷榜孔雀铺开领奖赛道了！'
    )
      continue;
    if (/权威|门禁|\bauthoritative\b|\bauthority gate\b/iu.test(value)) {
      rememberFailure(failures, `${relativePath} exposes internal status jargon: ${value}`);
    }
  }
}

const usedByCatalog = new Map([...catalogsByName.keys()].map((name) => [name, new Set()]));
function markCatalogKey(key) {
  for (const [name, values] of catalogsByName) {
    if (values.has(key)) usedByCatalog.get(name).add(key);
  }
}

const missingReferences = [];
for (const [relativePath, source] of sourceTextByRelativePath) {
  const registeredAliases = new Set();
  try {
    for (const key of registeredCopyReferences(
      relativePath,
      source,
      availableKeys,
      registeredAliases,
    ))
      markCatalogKey(key);
  } catch (error) {
    rememberFailure(failures, error);
  }
  for (const key of translationCopyReferences(relativePath, source)) {
    if (availableKeys.has(key)) markCatalogKey(key);
    else missingReferences.push(`${relativePath}:${key}`);
  }
  // Core/game workspaces intentionally use closed copy registries. Preserve
  // the existing source->catalog boundary and do not count their local keys
  // as consumers of the global catalogs.
  if (!source.includes('useCoreCopy') && !source.includes('useGameCopy')) {
    for (const key of stringLiteralValues(source)) {
      if (availableKeys.has(key)) markCatalogKey(key);
    }
  }
  // The core workspace intentionally uses its own closed copy registry; its
  // `t()` references are validated alongside that registry.
  if (source.includes('useCoreCopy')) continue;
  for (const pattern of keyPatterns) {
    for (const match of source.matchAll(pattern)) {
      const key = match[2];
      if (!availableKeys.has(key) && !registeredAliases.has(key))
        missingReferences.push(`${relativePath}:${key}`);
    }
  }
}
try {
  for (const key of stewardPermissionCopyReferences(
    sourceTextByRelativePath.get('src/shared/operations/stewardPermissions.ts') ?? '',
    sourceTextByRelativePath.get('src/shared/components/StewardPermissionEditor.tsx') ?? '',
  )) {
    if (availableKeys.has(key)) markCatalogKey(key);
    else missingReferences.push('steward permission catalog:' + key);
  }
} catch (error) {
  rememberFailure(failures, error);
}

if (missingReferences.length > 0) {
  rememberFailure(
    failures,
    `Source references missing catalog keys:\n${missingReferences.sort().join('\n')}`,
  );
} else {
  process.stdout.write('source: all static translation and route-label keys resolve\n');
}

if (!Array.isArray(dynamicCopyKeys)) {
  rememberFailure(failures, 'dynamic copy manifest must export an array');
} else {
  const seenManifestKeys = new Set();
  for (const entry of dynamicCopyKeys) {
    if (!entry || typeof entry !== 'object') {
      rememberFailure(failures, 'dynamic copy manifest contains a non-object entry');
      continue;
    }
    const { catalog, key, source, anchor, reason } = entry;
    if (typeof catalog !== 'string' || !catalogsByName.has(catalog)) {
      rememberFailure(failures, `dynamic copy manifest has unknown catalog: ${String(catalog)}`);
      continue;
    }
    if (typeof key !== 'string' || !exactCatalogKeyPattern.test(key)) {
      rememberFailure(
        failures,
        `dynamic copy manifest key must be one exact leaf without wildcards: ${String(key)}`,
      );
      continue;
    }
    const manifestIdentity = `${catalog}:${key}`;
    if (seenManifestKeys.has(manifestIdentity)) {
      rememberFailure(failures, `dynamic copy manifest duplicate: ${manifestIdentity}`);
      continue;
    }
    seenManifestKeys.add(manifestIdentity);
    if (!catalogsByName.get(catalog).has(key)) {
      rememberFailure(failures, `dynamic copy manifest key is absent from ${catalog}: ${key}`);
      continue;
    }
    if (typeof source !== 'string' || source.startsWith('/') || source.includes('..')) {
      rememberFailure(
        failures,
        `dynamic copy manifest source must be a relative path: ${String(source)}`,
      );
      continue;
    }
    const relativeSource = normalizedSourcePath(source);
    const sourceText = sourceTextByRelativePath.get(relativeSource);
    if (!sourceText) {
      rememberFailure(
        failures,
        `dynamic copy manifest source is not a production source file: ${source}`,
      );
      continue;
    }
    if (typeof anchor !== 'string' || !anchor.trim()) {
      rememberFailure(failures, `dynamic copy manifest anchor is empty: ${manifestIdentity}`);
      continue;
    }
    if (!stripComments(sourceText).includes(anchor)) {
      rememberFailure(
        failures,
        `dynamic copy manifest anchor is not live code in ${source}: ${anchor}`,
      );
      continue;
    }
    if (!dynamicEvidencePattern.test(anchor)) {
      rememberFailure(
        failures,
        `dynamic copy manifest anchor lacks restricted dynamic evidence: ${manifestIdentity}`,
      );
      continue;
    }
    const anchorKeyError = dynamicAnchorKeyError(catalog, key, anchor);
    if (anchorKeyError) {
      rememberFailure(failures, anchorKeyError);
      continue;
    }
    if (typeof reason !== 'string' || !reason.trim()) {
      rememberFailure(failures, `dynamic copy manifest reason is empty: ${manifestIdentity}`);
      continue;
    }
    usedByCatalog.get(catalog).add(key);
  }
}

// The native fishing scene consumes the release compiler's exact phrase list.
for (const key of nativeLakeCopyKeys) markCatalogKey(key);

const orphaned = [];
for (const [name, values] of catalogsByName) {
  const used = usedByCatalog.get(name);
  for (const key of values.keys()) {
    if (!used.has(key)) orphaned.push(`${name} -> ${key}`);
  }
}
if (orphaned.length) {
  rememberFailure(
    failures,
    `Catalog keys defined but not used by production sources (orphan):\n${orphaned.join('\n')}`,
  );
} else {
  process.stdout.write(
    'reverse: every catalog key is used by a production source or an audited dynamic manifest entry\n',
  );
}

if (failures.length) throw new Error(failures.join('\n'));
