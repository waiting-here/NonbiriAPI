import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(scriptDir, '../src');

const EXCLUDED_DIRS = [
  `${path.sep}games${path.sep}`,
  `${path.sep}activities${path.sep}lake-notes${path.sep}`,
  `${path.sep}gacha-preview${path.sep}`,
  `${path.sep}sp-review-preview${path.sep}`,
];

const CANONICAL_ALLOWLIST = {
  rawTable: new Set([path.normalize('shared/components/ui/DataTable.tsx')]),
  rawDetails: new Set([
    path.normalize('shared/components/ui/Fold.tsx'),
    path.normalize('shared/components/ui/MoreMenu.tsx'),
  ]),
};

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const allFiles = walk(srcDir);
const findings = {
  replacementChar: [],
  crlf: [],
  opsClass: [],
  legacyBtn: [],
  rawTable: [],
  rawDetails: [],
  pxMediaQuery: [],
};

for (const file of allFiles) {
  const rel = path.relative(srcDir, file);
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.includes('\uFFFD')) {
    findings.replacementChar.push(rel);
  }
  if (raw.includes('\r\n')) {
    findings.crlf.push(rel);
  }
  if (/\.test\.(ts|tsx)$/.test(file)) continue;
  if (EXCLUDED_DIRS.some((segment) => file.includes(segment))) continue;

  const lines = raw.split('\n');
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/(?<![-\w])ops-[a-z-]+/.test(line)) {
      findings.opsClass.push(`${rel}:${lineNo}`);
    }
    const isLegacyBtn =
      file.endsWith('.tsx') || file.endsWith('.ts')
        ? /(?:className\s*=\s*(?:["'`][^"'`]*|\{[^}]*)|['"`\s])(?<![-\w])(?:btn(?:-(?:primary|secondary|danger|ghost|sm|outline|block)|--[a-z-]+)?|nb-button(?:--[a-z-]+)?)(?![-\w])/.test(
            line,
          )
        : /(?:^|[\s,>+~:])\.(?:btn(?:-(?:primary|secondary|danger|ghost|sm|outline|block)|--[a-z-]+)?|nb-button(?:--[a-z-]+)?)(?=[\s,{.:[\]#>+~]|$)/.test(
            line,
          );
    if (isLegacyBtn) {
      findings.legacyBtn.push(`${rel}:${lineNo}`);
    }
    if (file.endsWith('.tsx') && !CANONICAL_ALLOWLIST.rawTable.has(rel) && /<table[\s>]/.test(line)) {
      findings.rawTable.push(`${rel}:${lineNo}`);
    }
    if (
      file.endsWith('.tsx') &&
      !CANONICAL_ALLOWLIST.rawDetails.has(rel) &&
      /<details[\s>]/.test(line)
    ) {
      findings.rawDetails.push(`${rel}:${lineNo}`);
    }
    if (file.endsWith('.css') && /@media[^{]*\d+px/.test(line)) {
      findings.pxMediaQuery.push(`${rel}:${lineNo}`);
    }
  });
}

const summary = Object.fromEntries(Object.entries(findings).map(([k, v]) => [k, v.length]));
const reportOnly = process.argv.includes('--report');

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ summary, findings }, null, 2));
} else {
  console.log('UI consistency check summary:', summary);
  for (const [key, list] of Object.entries(findings)) {
    if (list.length > 0) {
      console.log(`  ${key} (${list.length}):`, list.slice(0, 12).join(', '));
    }
  }
}

const totalViolations = Object.values(summary).reduce((acc, n) => acc + n, 0);
if (!reportOnly && totalViolations > 0) {
  process.exit(1);
}
