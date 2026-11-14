// Ein Befehl vom PC aus: Web-Paket bauen, auf den Proxmox-Host kopieren, dort Container anlegen/aktualisieren.
//
//   npm run deploy:pve -- 192.168.1.10                 (Update des vorhandenen Containers)
//   npm run deploy:pve -- 192.168.1.10 CREATE=1        (erstmalig: Container anlegen)
//   npm run deploy:pve -- 192.168.1.10 CTID=123 DAWNTUNE_HOSTS="dawntune.lan 192.168.1.50"
//
// Nutzt ssh/scp (Windows-OpenSSH). Ohne SSH-Schlüssel fragt ssh nach dem root-Passwort des Hosts (zweimal: Kopieren, Ausführen).
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [host, ...vars] = process.argv.slice(2);
if (!host) {
  console.error('Aufruf: npm run deploy:pve -- <IP-oder-Name-des-Proxmox-Hosts> [CTID=123] [DAWNTUNE_HOSTS="…"] [DAWNTUNE_MODE=http]');
  process.exit(1);
}
const allowed = /^(CTID|CREATE|STORAGE|BRIDGE|NET|DAWNTUNE_HOSTS|DAWNTUNE_MODE|DAWNTUNE_PORT)=/;
for (const v of vars) if (!allowed.test(v)) { console.error(`Unbekannte Option: ${v}`); process.exit(1); }

const root = process.cwd();
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
const target = host.includes('@') ? host : `root@${host}`;
const run = (cmd, args, hint) => {
  try {
    execFileSync(cmd, args, { stdio: 'inherit', cwd: root });
  } catch {
    console.error(`
Fehlgeschlagen: ${hint}`);
    process.exit(1);
  }
};

console.log('==> Paket bauen');
execSync('npm run package:web', { stdio: 'inherit', cwd: root }); // über die Shell (npm.cmd unter Windows)

console.log(`==> Kopiere nach ${target}:/root/`);
run('scp', ['-o', 'ConnectTimeout=10', `release/dawntune-web-${version}.tar.gz`, 'deploy/lxc/pve-deploy.sh', `${target}:/root/`],
  `Kopieren nach ${target}. Ist der Host erreichbar und SSH für root aktiv? Test: ssh ${target}`);

console.log('==> Ausführen auf dem Proxmox-Host');
const env = vars.map((v) => { const i = v.indexOf('='); return `${v.slice(0, i)}='${v.slice(i + 1).replace(/'/g, `'\\''`)}'`; }).join(' ');
run('ssh', ['-t', '-o', 'ConnectTimeout=10', target, `${env} bash /root/pve-deploy.sh`.trim()],
  'Installation auf dem Proxmox-Host – Meldung oben beachten.');
