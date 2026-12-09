// One command from the PC: build the web package, copy it to the Proxmox host, create/update the container there.
//
//   npm run deploy:pve -- 192.168.1.10                 (update the existing container)
//   npm run deploy:pve -- 192.168.1.10 CREATE=1        (first time: create the container)
//   npm run deploy:pve -- 192.168.1.10 CTID=123 DAWNTUNE_HOSTS="example.lan 192.168.1.50"
//
// Alternative without a PC: run the one-liner from deploy/lxc/README.md in the Proxmox shell (downloads the release).
// Uses ssh/scp (Windows OpenSSH). Without an SSH key, ssh asks for the host's root password (twice: copy, run).
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [host, ...vars] = process.argv.slice(2);
if (!host) {
  console.error('Usage: npm run deploy:pve -- <IP-or-name-of-the-Proxmox-host> [CTID=123] [DAWNTUNE_HOSTS="…"] [DAWNTUNE_MODE=http]');
  process.exit(1);
}
const allowed = /^(CTID|CREATE|STORAGE|BRIDGE|NET|DAWNTUNE_HOSTS|DAWNTUNE_MODE|DAWNTUNE_PORT)=/;
for (const v of vars) if (!allowed.test(v)) { console.error(`Unknown option: ${v}`); process.exit(1); }

const root = process.cwd();
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
const target = host.includes('@') ? host : `root@${host}`;
const run = (cmd, args, hint) => {
  try {
    execFileSync(cmd, args, { stdio: 'inherit', cwd: root });
  } catch {
    console.error(`
Failed: ${hint}`);
    process.exit(1);
  }
};

console.log('==> Build package');
execSync('npm run package:web', { stdio: 'inherit', cwd: root }); // via the shell (npm.cmd on Windows)

console.log(`==> Copying to ${target}:/root/`);
run('scp', ['-o', 'ConnectTimeout=10', `release/dawntune-web-${version}.tar.gz`, 'deploy/lxc/pve-deploy.sh', `${target}:/root/`],
  `copying to ${target}. Is the host reachable and SSH enabled for root? Test: ssh ${target}`);

console.log('==> Running on the Proxmox host');
const env = vars.map((v) => { const i = v.indexOf('='); return `${v.slice(0, i)}='${v.slice(i + 1).replace(/'/g, `'\\''`)}'`; }).join(' ');
run('ssh', ['-t', '-o', 'ConnectTimeout=10', target, `${env} DAWNTUNE_BUNDLE=/root/dawntune-web-${version}.tar.gz bash /root/pve-deploy.sh`.trim()],
  'installation on the Proxmox host; see the message above.');
