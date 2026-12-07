// Builds the deploy package for an LXC container: release/dawntune-web-<version>.tar.gz
// Contents: dawntune-web/{www/ (dist), install.sh, README.md}. Prerequisite: npm run build.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = process.cwd();
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing – run npm run build first');

const stage = join(root, 'release', 'stage');
const pkg = join(stage, 'dawntune-web');
rmSync(stage, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });
cpSync(join(root, 'dist'), join(pkg, 'www'), { recursive: true });
// install.sh is guaranteed to use LF (even if Git on Windows checked it out with CRLF)
writeFileSync(join(pkg, 'install.sh'), readFileSync(join(root, 'deploy', 'lxc', 'install.sh'), 'utf-8').replace(/\r\n/g, '\n'), { mode: 0o755 });
writeFileSync(join(pkg, 'README.md'), readFileSync(join(root, 'deploy', 'lxc', 'README.md'), 'utf-8').replace(/dawntune-web-1\.0\.0/g, `dawntune-web-${version}`));
writeFileSync(join(pkg, 'VERSION'), `${version}\n`);

const out = join(root, 'release', `dawntune-web-${version}.tar.gz`);
rmSync(out, { force: true });
// relative paths: GNU tar (Git Bash) would otherwise interpret "C:" as a remote host
execFileSync('tar', ['-czf', `release/dawntune-web-${version}.tar.gz`, '-C', 'release/stage', 'dawntune-web'], { stdio: 'inherit', cwd: root });
rmSync(stage, { recursive: true, force: true });
console.log(`Package: ${out} (${(statSync(out).size / 1048576).toFixed(1)} MB)`);
