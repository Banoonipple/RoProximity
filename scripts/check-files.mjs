// Static checks: every file referenced by the manifest, HTML pages and JS imports exists,
// and no unsafe DOM/eval patterns or remote scripts are used.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const problems = [];
const must = (p, from) => {
  if (!existsSync(join(root, p))) problems.push(`Missing ${p} (referenced by ${from})`);
};

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
Object.values(manifest.icons).forEach((p) => must(p, 'manifest icons'));
Object.values(manifest.action.default_icon).forEach((p) => must(p, 'manifest action'));
must(manifest.action.default_popup, 'manifest action');
must(manifest.background.service_worker, 'manifest background');
must(manifest.options_ui.page, 'manifest options_ui');
for (const cs of manifest.content_scripts) [...cs.js, ...cs.css].forEach((p) => must(p, 'manifest content_scripts'));

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (['node_modules', '.git', 'dist', '.impeccable'].includes(f)) return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const files = walk(root);

for (const file of files.filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(file, 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
    const target = resolve(dirname(file), m[1]);
    if (!existsSync(target)) problems.push(`Missing ${relative(root, target)} (referenced by ${relative(root, file)})`);
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) problems.push(`Inline script in ${relative(root, file)}`);
  if (/src="https?:/.test(html)) problems.push(`Remote resource in ${relative(root, file)}`);
}

const runtimeJs = files.filter((f) => f.endsWith('.js') && !f.includes('/tests/') && !f.includes('/scripts/'));
for (const file of runtimeJs) {
  const js = readFileSync(file, 'utf8');
  for (const m of js.matchAll(/from\s+'([^']+)'/g)) {
    if (!m[1].startsWith('.')) problems.push(`Bare import ${m[1]} in ${relative(root, file)}`);
    else if (!existsSync(resolve(dirname(file), m[1]))) problems.push(`Missing import ${m[1]} in ${relative(root, file)}`);
  }
  const code = js.replace(/\/\/.*$/gm, '');
  for (const [re, what] of [[/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML/, 'unsafe HTML injection'], [/\beval\s*\(|new Function\s*\(/, 'eval'], [/document\.cookie/, 'cookie access'], [/chrome\.cookies/, 'cookies API']]) {
    if (re.test(code)) problems.push(`${what} in ${relative(root, file)}`);
  }
}

if (problems.length) {
  console.error(`✗ ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ ${files.length} files checked: references resolve, no inline/remote scripts, no innerHTML/eval/cookie access.`);
