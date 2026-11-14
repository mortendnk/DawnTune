# DawnTune Web auf Proxmox (LXC)

Dieses Paket enthält die fertig gebaute Web-App (`www/`) und `install.sh`. Das Skript richtet **Caddy** mit **HTTPS** ein.
HTTPS ist Pflicht: Chrome und Edge erlauben den Zugriff auf den Dongle (WebHID) nur über HTTPS oder `localhost`.

## Schnellweg: ein Befehl vom PC (im Projektordner)

Erstmalig (legt den Container an):

```bash
npm run deploy:pve -- <IP-des-Proxmox-Hosts> CREATE=1
```

Updates (aktualisiert nur den vorhandenen Container, legt nie einen neuen an):

```bash
npm run deploy:pve -- <IP-des-Proxmox-Hosts>
```

Baut das Paket, kopiert es per `scp` auf den Host und führt dort `pve-deploy.sh` aus. Der Container wird über die gemerkte
ID (`/root/.dawntune-ctid` auf dem Host) bzw. den Hostnamen `dawntune` gefunden; ohne Treffer bricht das Skript ab, statt
etwas anzulegen. Unter Windows-PowerShell `npm.cmd` statt `npm` verwenden. Ohne SSH-Schlüssel fragt ssh zweimal
nach dem root-Passwort des Hosts. Optionen hinten anhängen, z. B. `CTID=150`, `BRIDGE=vmbr1`,
`NET="ip=192.168.1.50/24,gw=192.168.1.1"`, `DAWNTUNE_HOSTS="dawntune.lan 192.168.1.50"` oder `DAWNTUNE_MODE=http`.

Danach weiter mit Schritt 3 (CA einmalig importieren).

## Manuell

## 1. Container anlegen (Proxmox-Shell)

Debian-12-Template, 1 Kern, 256 MB RAM und 2 GB Disk reichen. `<ID>` und die Bridge an dein Netz anpassen:

```bash
pveam update && pveam download local debian-12-standard_12.12-1_amd64.tar.zst
```

```bash
pct create <ID> local:vztmpl/debian-12-standard_12.12-1_amd64.tar.zst --hostname dawntune --cores 1 --memory 256 --rootfs local-lvm:2 --net0 name=eth0,bridge=vmbr0,ip=dhcp --unprivileged 1 --features nesting=1 --start 1
```

Den genauen Template-Namen zeigt `pveam available | grep debian-12`.

## 2. Paket hineinkopieren und installieren

```bash
pct push <ID> dawntune-web-1.0.0.tar.gz /root/dawntune-web.tar.gz
```

```bash
pct exec <ID> -- bash -c "cd /root && tar xzf dawntune-web.tar.gz && bash dawntune-web/install.sh"
```

Am Ende gibt das Skript die URLs aus, z. B. `https://192.168.1.50/`.

Feste Namen statt automatisch erkannter IP und Hostname:

```bash
pct exec <ID> -- bash -c "cd /root && DAWNTUNE_HOSTS='dawntune.lan 192.168.1.50' bash dawntune-web/install.sh"
```

## 3. Einmalig pro PC: der internen CA vertrauen

Caddy stellt die HTTPS-Zertifikate selbst aus (eigene Zertifizierungsstelle im Container). Damit Chrome/Edge die Seite
als sicher einstufen:

1. `http://<IP-des-Containers>/dawntune-ca.crt` öffnen und die Datei speichern.
2. Doppelklick → **Zertifikat installieren** → **Lokaler Computer** → **Alle Zertifikate in folgendem Speicher speichern** →
   **Vertrauenswürdige Stammzertifizierungsstellen** → Fertig stellen.
3. Chrome/Edge komplett schließen und neu öffnen, dann `https://<IP>/` aufrufen. Das Schloss muss ohne Warnung erscheinen.

Der Fingerabdruck steht am Ende der Installationsausgabe zum Vergleichen. Die CA bleibt bei Updates erhalten.

Über das Installieren-Symbol in der Adressleiste lässt sich DawnTune als App installieren (eigenes Fenster, offline).

## Update

Neues Paket hineinkopieren und `install.sh` erneut ausführen (Schritt 2). Web-Dateien werden ersetzt, die CA bleibt.

## Hinter vorhandenem Reverse-Proxy (z. B. Nginx Proxy Manager)

Wenn du schon eine Domain mit echtem Zertifikat hast:

```bash
pct exec <ID> -- bash -c "cd /root && DAWNTUNE_MODE=http DAWNTUNE_PORT=8080 bash dawntune-web/install.sh"
```

Dann im Reverse-Proxy eine HTTPS-Domain auf `http://<IP>:8080` zeigen lassen. Ein CA-Import entfällt.

## Fehlersuche

- `pct exec <ID> -- journalctl -u caddy -n 50`
- Seite lädt, aber „Gerät koppeln“ fehlt: die Seite läuft nicht als sicherer Kontext (CA nicht importiert oder per HTTP aufgerufen).
- Die vorherige Caddy-Konfiguration liegt als `/etc/caddy/Caddyfile.vor-dawntune` im Container.
