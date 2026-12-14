// Packs only what the Add On runs on into luna-group-manager.lunaaddon: `npm run pack`.
// `ua-builder pack` zips the whole folder (less tests, node_modules, dotfiles), which would
// ship the developer notes (CLAUDE.md, the spec), docs/ and scripts/ to every user.
// This copies the shipping files into a temporary folder of the same name and packs that.
import { cpSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHIP = [
  'manifest.json', 'index.html', 'icon.png', 'screenshot.png', 'LICENSE', 'README.md',
  'facts.js', 'groups.js', 'moves.js', 'smart.js', 'presets.js', 'strips.js', 'tutorial.js', 'main.js',
  'vendor',
];
// LUNA names the installed folder from the manifest's package_name ("Group Manager"), not this.
const NAME = 'luna-group-manager';
const work = mkdtempSync(join(tmpdir(), `${NAME}-`));
const dir = join(work, NAME);
mkdirSync(dir);
try {
  for (const f of SHIP) cpSync(join(root, f), join(dir, f), { recursive: true });
  const cli = join(root, 'node_modules', '.bin', 'ua-builder');
  // --no-vendor: vendor/ is copied as it is in the repo.
  execFileSync(cli, ['pack', dir, '--no-vendor', '--out', join(root, `${NAME}.lunaaddon`)], { stdio: 'inherit' });
} finally {
  rmSync(work, { recursive: true, force: true });
}
