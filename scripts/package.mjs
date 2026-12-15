// Build dist/RoProximity/ (load-unpacked directory) and dist/RoProximity-<version>.zip.
// No bundling is needed: the extension ships plain ES modules.
import { cpSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const dist = join(root, 'dist');
const out = join(dist, 'RoProximity');
const INCLUDE = ['manifest.json', 'background', 'api', 'algorithms', 'storage', 'popup', 'dashboard', 'content', 'settings', 'assets', 'utils', 'demo', 'styles', 'README.md', 'PRIVACY.md', 'LICENSE'];

rmSync(dist, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const p of INCLUDE) cpSync(join(root, p), join(out, p), { recursive: true });

const zip = join(dist, `RoProximity-${version}.zip`);
try {
  execFileSync('zip', ['-r', '-q', '-X', zip, '.'], { cwd: out });
  console.log(`✓ ${zip}`);
} catch {
  console.warn('zip command not found — skipped ZIP. Install it with: sudo apt install zip');
}
console.log(`✓ Load-unpacked directory: ${out}`);
