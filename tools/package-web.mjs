// Baut das Deploy-Paket für einen LXC-Container: release/dawntune-web-<version>.tar.gz
// Inhalt: dawntune-web/{www/ (dist), install.sh, README.md}. Voraussetzung: npm run build.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = process.cwd();
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ fehlt – zuerst npm run build');

const stage = join(root, 'release', 'stage');
const pkg = join(stage, 'dawntune-web');
rmSync(stage, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });
cpSync(join(root, 'dist'), join(pkg, 'www'), { recursive: true });
// install.sh garantiert mit LF (auch wenn Git unter Windows CRLF ausgecheckt hätte)
writeFileSync(join(pkg, 'install.sh'), readFileSync(join(root, 'deploy', 'lxc', 'install.sh'), 'utf-8').replace(/\r\n/g, '\n'), { mode: 0o755 });
writeFileSync(join(pkg, 'README.md'), readFileSync(join(root, 'deploy', 'lxc', 'README.md'), 'utf-8').replace(/dawntune-web-1\.0\.0/g, `dawntune-web-${version}`));
writeFileSync(join(pkg, 'VERSION'), `${version}\n`);

const out = join(root, 'release', `dawntune-web-${version}.tar.gz`);
rmSync(out, { force: true });
// relative Pfade: GNU tar (Git Bash) deutet „C:“ sonst als Remote-Host
execFileSync('tar', ['-czf', `release/dawntune-web-${version}.tar.gz`, '-C', 'release/stage', 'dawntune-web'], { stdio: 'inherit', cwd: root });
rmSync(stage, { recursive: true, force: true });
console.log(`Paket: ${out} (${(statSync(out).size / 1048576).toFixed(1)} MB)`);
