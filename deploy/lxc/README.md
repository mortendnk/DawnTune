# DawnTune web on Proxmox (LXC)

This package contains the built web app (`www/`) and `install.sh`. The script sets up **Caddy** with **HTTPS**.
HTTPS is mandatory: Chrome and Edge only allow access to the dongle (WebHID) over HTTPS or on `localhost`.

## Quickest way: one command in the Proxmox shell

Open the shell of your Proxmox node (web UI → node → **Shell**) and run, the first time:

```bash
CREATE=1 bash -c "$(curl -fsSL https://raw.githubusercontent.com/mortendnk/DawnTune/main/deploy/lxc/pve-deploy.sh)"
```

To **update** later, run the same line without `CREATE=1`:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/mortendnk/DawnTune/main/deploy/lxc/pve-deploy.sh)"
```

The script downloads the latest release (`dawntune-web.tar.gz`) from GitHub and checks its SHA-256 checksum, plus its
signature if `cosign` is installed. Then it updates the existing DawnTune container. Without `CREATE=1` it never creates
a container: if it finds none, it stops and changes nothing.

Updates keep the settings of the last installation: mode (`https` or `http`), port and explicitly given host names.
A container behind a reverse proxy therefore stays in HTTP mode. To change a setting, pass it once, e.g.
`DAWNTUNE_MODE=http DAWNTUNE_PORT=8080 bash -c "$(curl …)"`. The other options below work the same way, and
`DAWNTUNE_VERSION=v1.1.0` installs a specific release.

## Alternative: one command from your PC (in the project folder)

This builds the package from your working copy instead of downloading a release. The first time, this creates the container:

```bash
npm run deploy:pve -- <proxmox-host-ip> CREATE=1
```

Updates only touch the existing container and never create a new one:

```bash
npm run deploy:pve -- <proxmox-host-ip>
```

The command does three things:

1. builds the package;
2. copies it to the host via `scp`;
3. runs `pve-deploy.sh` there.

The script finds the container by the ID it remembered (`/root/.dawntune-ctid` on the host) or by the hostname `dawntune` (also `dawntune.<domain>`). If neither matches, it aborts instead of creating anything.

On Windows PowerShell use `npm.cmd` instead of `npm`. Without an SSH key, ssh asks for the host's root password twice.

You can append options:

- `CTID=150`
- `BRIDGE=vmbr1`
- `NET="ip=192.168.1.50/24,gw=192.168.1.1"`
- `DAWNTUNE_HOSTS="dawntune.lan 192.168.1.50"`
- `DAWNTUNE_MODE=http`

Then continue with step 3 (import the CA once).

## Manual installation

### 1. Create the container (Proxmox shell)

A Debian 12 template with 1 core, 256 MB RAM and 2 GB disk is enough. Adjust `<ID>` and the bridge to your network:

```bash
pveam update && pveam download local debian-12-standard_12.12-1_amd64.tar.zst
```

```bash
pct create <ID> local:vztmpl/debian-12-standard_12.12-1_amd64.tar.zst --hostname dawntune --cores 1 --memory 256 --rootfs local-lvm:2 --net0 name=eth0,bridge=vmbr0,ip=dhcp --unprivileged 1 --features nesting=1 --start 1
```

`pveam available | grep debian-12` shows the exact template name.

### 2. Copy the package in and install

```bash
pct push <ID> dawntune-web-<version>.tar.gz /root/dawntune-web.tar.gz
```

```bash
pct exec <ID> -- bash -c "cd /root && tar xzf dawntune-web.tar.gz && bash dawntune-web/install.sh"
```

At the end the script prints the URLs, e.g. `https://192.168.1.50/`.

To use fixed names instead of the automatically detected IP and hostname:

```bash
pct exec <ID> -- bash -c "cd /root && DAWNTUNE_HOSTS='dawntune.lan 192.168.1.50' bash dawntune-web/install.sh"
```

### 3. Once per PC: trust the internal CA

Caddy issues the HTTPS certificates itself, from its own certificate authority inside the container. For Chrome/Edge to treat the site as secure:

1. Open `http://<container-ip>/dawntune-ca.crt` and save the file.
2. On Windows: double-click the file and go through **Install Certificate**:
   1. choose **Local Machine**;
   2. choose **Place all certificates in the following store**;
   3. pick **Trusted Root Certification Authorities**;
   4. click **Finish**.

   On macOS/Linux, add it to the system trust store instead.
3. Fully close and reopen Chrome/Edge, then open `https://<ip>/`. The padlock must appear without a warning.

Compare the fingerprint with the one printed at the end of the installation output. The CA is kept across updates.

You can install DawnTune as an app via the install icon in the address bar (own window, works offline).

## Updating

Easiest: the Proxmox shell one-liner above. Manually: copy the new package in and run `install.sh` again (step 2).
The web files are replaced; the CA, the mode, the port and given host names stay (`/etc/dawntune/install.env`).
The installed version is in `/etc/dawntune/VERSION`.

## Behind an existing reverse proxy (e.g. Nginx Proxy Manager)

If you already have a domain with a real certificate:

```bash
pct exec <ID> -- bash -c "cd /root && DAWNTUNE_MODE=http DAWNTUNE_PORT=8080 bash dawntune-web/install.sh"
```

Then point an HTTPS host in your reverse proxy to `http://<ip>:8080`. No CA import is needed.

## Troubleshooting

- `pct exec <ID> -- journalctl -u caddy -n 50`
- The page loads but "Pair device" is missing: the page is not running in a secure context. Either the CA was not imported, or the page was opened via plain HTTP.
- The previous Caddy configuration is kept as `/etc/caddy/Caddyfile.vor-dawntune` in the container.
