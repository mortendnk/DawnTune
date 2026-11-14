#!/usr/bin/env bash
# DawnTune auf einem Proxmox-VE-Host installieren oder aktualisieren (läuft auf dem PVE-Host als root).
#
# Erwartet das Paket /root/dawntune-web-<version>.tar.gz (neueste Version wird genommen).
#  - Gibt es schon einen Container mit Hostname „dawntune“, wird er aktualisiert.
#  - Sonst wird einer angelegt: Debian 12, unprivilegiert, 1 Kern, 256 MB RAM, 2 GB Disk, DHCP, Autostart.
#
# Optionale Variablen:
#   CTID=123                    feste Container-ID (Standard: vorhandener „dawntune“ oder nächste freie)
#   STORAGE=local-lvm           Speicher für die Container-Disk (Standard: local-lvm, sonst erster passender)
#   BRIDGE=vmbr0                Netzwerk-Bridge
#   NET="ip=192.168.1.50/24,gw=192.168.1.1"   statt DHCP
#   DAWNTUNE_HOSTS="dawntune.lan 192.168.1.50" Namen/IPs fürs Zertifikat (Standard: IP + Hostname des Containers)
#   DAWNTUNE_MODE=http          nur HTTP auf Port 8080 (hinter vorhandenem Reverse-Proxy mit HTTPS)
set -euo pipefail

NAME=dawntune
BRIDGE="${BRIDGE:-vmbr0}"
NET="${NET:-ip=dhcp}"

command -v pct >/dev/null || { echo "Kein Proxmox-Host (pct fehlt). Dieses Skript läuft auf dem PVE-Host."; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Bitte als root ausführen."; exit 1; }

PKG="$(ls -1 /root/dawntune-web-*.tar.gz 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$PKG" ] || { echo "Paket /root/dawntune-web-*.tar.gz nicht gefunden."; exit 1; }
echo "==> Paket: $PKG"

# Vorhandenen Container per Hostname finden
if [ -z "${CTID:-}" ]; then
  for id in $(pct list | awk 'NR>1 {print $1}'); do
    if pct config "$id" 2>/dev/null | grep -qx "hostname: $NAME"; then CTID="$id"; break; fi
  done
fi

if [ -n "${CTID:-}" ] && pct status "$CTID" >/dev/null 2>&1; then
  echo "==> Container $CTID ($NAME) vorhanden – Update"
  pct status "$CTID" | grep -q running || pct start "$CTID"
else
  CTID="${CTID:-$(pvesh get /cluster/nextid)}"
  echo "==> Lege Container $CTID ($NAME) an"

  # Speicher für die Root-Disk wählen
  if [ -z "${STORAGE:-}" ]; then
    if pvesm status --content rootdir 2>/dev/null | awk 'NR>1 {print $1}' | grep -qx local-lvm; then STORAGE=local-lvm
    else STORAGE="$(pvesm status --content rootdir | awk 'NR>1 && $3=="active" {print $1; exit}')"; fi
  fi
  [ -n "$STORAGE" ] || { echo "Kein Speicher mit Inhalt 'rootdir' gefunden. STORAGE=... setzen."; exit 1; }

  # Debian-12-Template (neueste Version) bereitstellen
  TPL_STORE="$(pvesm status --content vztmpl | awk 'NR>1 && $3=="active" {print $1; exit}')"
  [ -n "$TPL_STORE" ] || { echo "Kein Speicher für Templates (vztmpl) gefunden."; exit 1; }
  pveam update >/dev/null
  TPL="$(pveam available --section system | awk '{print $2}' | grep -E '^debian-12-standard_.*_amd64\.tar\.(zst|gz|xz)$' | sort -V | tail -1)"
  [ -n "$TPL" ] || { echo "Kein Debian-12-Template in pveam gefunden."; exit 1; }
  if ! pveam list "$TPL_STORE" | grep -q "$TPL"; then
    echo "==> Lade Template $TPL"
    pveam download "$TPL_STORE" "$TPL"
  fi

  pct create "$CTID" "$TPL_STORE:vztmpl/$TPL" \
    --hostname "$NAME" --cores 1 --memory 256 --swap 256 \
    --rootfs "$STORAGE:2" --net0 "name=eth0,bridge=$BRIDGE,$NET" \
    --unprivileged 1 --features nesting=1 --onboot 1 --start 1 \
    --description "DawnTune – EQ-Controller für den Moondrop Dawn Pro 2"
fi

echo "==> Warte auf Netzwerk im Container"
IP=""
for _ in $(seq 1 60); do
  IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if [ -n "$IP" ] && pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1; then break; fi
  sleep 2
done
[ -n "$IP" ] || { echo "Container $CTID hat keine IP bekommen (Bridge $BRIDGE, DHCP?)."; exit 1; }
echo "    IP: $IP"

echo "==> Installiere im Container"
pct push "$CTID" "$PKG" /root/dawntune-web.tar.gz
pct exec "$CTID" -- env LANG=C.UTF-8 LC_ALL=C.UTF-8 \
  DAWNTUNE_HOSTS="${DAWNTUNE_HOSTS:-}" DAWNTUNE_MODE="${DAWNTUNE_MODE:-https}" DAWNTUNE_PORT="${DAWNTUNE_PORT:-8080}" \
  bash -c 'set -e; cd /root && rm -rf dawntune-web && tar xzf dawntune-web.tar.gz && bash dawntune-web/install.sh'
