#!/usr/bin/env bash
# Install or update DawnTune on a Proxmox VE host (runs on the PVE host as root).
#
# Expects the package /root/dawntune-web-<version>.tar.gz (the newest version is used).
#  - Updates the existing DawnTune container (remembered ID from /root/.dawntune-ctid, otherwise hostname "dawntune").
#  - Creates a new one ONLY with CREATE=1: Debian 12, unprivileged, 1 core, 256 MB RAM, 2 GB disk, DHCP, autostart.
#    Without CREATE=1 and without a found container the script aborts instead of creating anything.
#
# Optional variables:
#   CTID=123                    fixed container ID (takes precedence)
#   CREATE=1                    allow creation if no DawnTune container is found
#   STORAGE=local-lvm           storage for the container disk (default: local-lvm, otherwise the first suitable one)
#   BRIDGE=vmbr0                network bridge
#   NET="ip=192.168.1.50/24,gw=192.168.1.1"   instead of DHCP
#   DAWNTUNE_HOSTS="example.lan 192.168.1.50" names/IPs for the certificate (default: IP + hostname of the container)
#   DAWNTUNE_MODE=http          HTTP only on port 8080 (behind an existing reverse proxy with HTTPS)
set -euo pipefail

NAME=dawntune
BRIDGE="${BRIDGE:-vmbr0}"
NET="${NET:-ip=dhcp}"

command -v pct >/dev/null || { echo "Not a Proxmox host (pct missing). This script runs on the PVE host."; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Please run as root."; exit 1; }

PKG="$(ls -1 /root/dawntune-web-*.tar.gz 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$PKG" ] || { echo "Package /root/dawntune-web-*.tar.gz not found."; exit 1; }
echo "==> Package: $PKG"

STATE=/root/.dawntune-ctid

# All containers with hostname "dawntune" or "dawntune.<domain>". Note: read the output into a variable first, because
# `pct config | grep -q` aborts on a match under pipefail (SIGPIPE) and would falsely report "not found".
find_by_name() {
  local id cfg
  for id in $(pct list | awk 'NR>1 {print $1}'); do
    cfg="$(pct config "$id" 2>/dev/null || true)"
    if grep -qE "^hostname: ${NAME}(\.[^ ]+)?$" <<<"$cfg"; then echo "$id"; fi
  done
}
exists() { pct status "$1" >/dev/null 2>&1; }

if [ -n "${CTID:-}" ]; then
  echo "==> Container ID given: $CTID"
elif [ -f "$STATE" ] && exists "$(cat "$STATE")"; then
  CTID="$(cat "$STATE")"
  echo "==> Remembered container: $CTID"
else
  FOUND="$(find_by_name | xargs)"
  case "$(wc -w <<<"$FOUND")" in
    0) ;;
    1) CTID="$FOUND" ;;
    *) echo "Multiple containers with hostname $NAME found: $FOUND; please specify CTID=... Nothing changed."; exit 1 ;;
  esac
fi

if [ -n "${CTID:-}" ] && exists "$CTID"; then
  echo "==> Container $CTID exists; updating"
  ST="$(pct status "$CTID")"
  [[ "$ST" == *running* ]] || pct start "$CTID"
else
  if [ "${CREATE:-}" != "1" ]; then
    echo "No DawnTune container found${CTID:+ (CTID $CTID does not exist)}. Nothing created."
    echo "To create one, explicitly append CREATE=1."
    exit 1
  fi
  CTID="${CTID:-$(pvesh get /cluster/nextid)}"
  echo "==> Creating container $CTID ($NAME) (CREATE=1)"

  # Choose storage for the root disk
  if [ -z "${STORAGE:-}" ]; then
    STORES="$(pvesm status --content rootdir 2>/dev/null | awk 'NR>1 {print $1}')"
    if grep -qx local-lvm <<<"$STORES"; then STORAGE=local-lvm
    else STORAGE="$(pvesm status --content rootdir | awk 'NR>1 && $3=="active" {print $1; exit}')"; fi
  fi
  [ -n "$STORAGE" ] || { echo "No storage with content 'rootdir' found. Set STORAGE=..."; exit 1; }

  # Provide the Debian 12 template (newest version)
  TPL_STORE="$(pvesm status --content vztmpl | awk 'NR>1 && $3=="active" {print $1; exit}')"
  [ -n "$TPL_STORE" ] || { echo "No storage for templates (vztmpl) found."; exit 1; }
  pveam update >/dev/null
  TPL="$(pveam available --section system | awk '{print $2}' | grep -E '^debian-12-standard_.*_amd64\.tar\.(zst|gz|xz)$' | sort -V | tail -1)"
  [ -n "$TPL" ] || { echo "No Debian 12 template found in pveam."; exit 1; }
  HAVE_TPL="$(pveam list "$TPL_STORE")"
  if ! grep -qF "$TPL" <<<"$HAVE_TPL"; then
    echo "==> Downloading template $TPL"
    pveam download "$TPL_STORE" "$TPL"
  fi

  pct create "$CTID" "$TPL_STORE:vztmpl/$TPL" \
    --hostname "$NAME" --cores 1 --memory 256 --swap 256 \
    --rootfs "$STORAGE:2" --net0 "name=eth0,bridge=$BRIDGE,$NET" \
    --unprivileged 1 --features nesting=1 --onboot 1 --start 1 \
    --description "DawnTune – EQ controller for the Moondrop Dawn Pro 2"
fi

echo "==> Waiting for network in the container"
IP=""
for _ in $(seq 1 60); do
  IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if [ -n "$IP" ] && pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1; then break; fi
  sleep 2
done
[ -n "$IP" ] || { echo "Container $CTID did not get an IP (bridge $BRIDGE, DHCP?)."; exit 1; }
echo "    IP: $IP"

echo "==> Installing in the container"
pct push "$CTID" "$PKG" /root/dawntune-web.tar.gz
pct exec "$CTID" -- env LANG=C.UTF-8 LC_ALL=C.UTF-8 \
  DAWNTUNE_HOSTS="${DAWNTUNE_HOSTS:-}" DAWNTUNE_MODE="${DAWNTUNE_MODE:-https}" DAWNTUNE_PORT="${DAWNTUNE_PORT:-8080}" \
  bash -c 'set -e; cd /root && rm -rf dawntune-web && tar xzf dawntune-web.tar.gz && bash dawntune-web/install.sh'

echo "$CTID" > "$STATE"
echo "(Container ID $CTID remembered in $STATE)"
