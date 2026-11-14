#!/usr/bin/env bash
# DawnTune Web – Installation/Update in einem Debian- oder Ubuntu-LXC (Proxmox).
#
#   bash install.sh                      # HTTPS mit interner CA für die IP(s) und den Hostnamen des Containers
#   DAWNTUNE_HOSTS="dawntune.lan 192.168.1.50" bash install.sh
#   DAWNTUNE_MODE=http DAWNTUNE_PORT=8080 bash install.sh   # nur HTTP, hinter eigenem Reverse-Proxy mit echtem Zertifikat
#   DAWNTUNE_PRINT_CONFIG=1 bash install.sh                 # nur die erzeugte Caddy-Konfiguration ausgeben (nichts ändern)
#
# Warum HTTPS: WebHID (Zugriff auf den Dongle) gibt es nur in einem „Secure Context“ – HTTPS oder localhost.
# Unter http://<IP> bietet Chrome/Edge das Gerät gar nicht an.
#
# Mehrfach ausführbar: ein erneuter Aufruf aktualisiert die Web-Dateien und behält die CA (Clients bleiben vertraut).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WWW_SRC="$HERE/www"
WWW="${DAWNTUNE_WWW:-/var/www/dawntune}"
CA_DIR="${DAWNTUNE_CA_DIR:-/var/www/dawntune-ca}"
MODE="${DAWNTUNE_MODE:-https}"
PORT="${DAWNTUNE_PORT:-8080}"

if [ -z "${DAWNTUNE_HOSTS:-}" ]; then
  IPS="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || true)"
  DAWNTUNE_HOSTS="$IPS $(hostname)"
fi
HOSTS="$(echo "$DAWNTUNE_HOSTS" | xargs)"

SITE_BODY="	root * $WWW
	encode zstd gzip
	@nocache path / /index.html /sw.js /registerSW.js /manifest.webmanifest
	header @nocache Cache-Control \"no-cache\"
	header /assets/* Cache-Control \"public, max-age=31536000, immutable\"
	header /manifest.webmanifest Content-Type \"application/manifest+json\"
	header {
		X-Content-Type-Options nosniff
		Referrer-Policy no-referrer
	}
	file_server"

caddyfile() {
  if [ "$MODE" = "http" ]; then
    cat <<EOF
# DawnTune – erzeugt von install.sh (Modus http, hinter Reverse-Proxy mit HTTPS betreiben)
{
	auto_https off
}

:$PORT {
$SITE_BODY
}
EOF
  else
    local http_addrs https_addrs
    http_addrs="$(for h in $HOSTS; do printf 'http://%s, ' "$h"; done | sed 's/, $//')"
    https_addrs="$(for h in $HOSTS; do printf '%s, ' "$h"; done | sed 's/, $//')"
    cat <<EOF
# DawnTune – erzeugt von install.sh (Modus https, interne CA von Caddy)
{
	skip_install_trust
}

# Über HTTP nur das CA-Zertifikat zum Herunterladen, alles andere auf HTTPS umleiten
$http_addrs {
	handle /dawntune-ca.crt {
		root * $CA_DIR
		header Content-Type application/x-x509-ca-cert
		file_server
	}
	handle {
		redir https://{host}{uri} 308
	}
}

$https_addrs {
	tls internal
$SITE_BODY
}
EOF
  fi
}

if [ "${DAWNTUNE_PRINT_CONFIG:-}" = "1" ]; then caddyfile; exit 0; fi

[ "$(id -u)" -eq 0 ] || { echo "Bitte als root ausführen."; exit 1; }
[ -f "$WWW_SRC/index.html" ] || { echo "Web-Dateien fehlen ($WWW_SRC/index.html). Paket vollständig entpackt?"; exit 1; }

echo "==> Pakete"
if ! command -v caddy >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq caddy ca-certificates >/dev/null
fi
caddy version

echo "==> Web-Dateien nach $WWW"
mkdir -p "$WWW" "$CA_DIR"
# Ersetzen statt Mischen: alte Assets mit Hash-Namen entfernen
rm -rf "$WWW.new"
cp -a "$WWW_SRC" "$WWW.new"
rm -rf "$WWW.old"
[ -d "$WWW" ] && mv "$WWW" "$WWW.old"
mv "$WWW.new" "$WWW"
rm -rf "$WWW.old"
chown -R root:root "$WWW"
find "$WWW" -type d -exec chmod 755 {} +
find "$WWW" -type f -exec chmod 644 {} +

echo "==> Caddy-Konfiguration ($MODE)"
CADDYFILE=/etc/caddy/Caddyfile
[ -f "$CADDYFILE" ] && [ ! -f "$CADDYFILE.vor-dawntune" ] && cp "$CADDYFILE" "$CADDYFILE.vor-dawntune"

# Erst prüfen, dann ersetzen: eine fehlerhafte Konfiguration lässt die bisherige unangetastet
TMP_CF="$(mktemp)"
caddyfile > "$TMP_CF"
if ! caddy validate --config "$TMP_CF" --adapter caddyfile; then
  echo "Erzeugte Caddy-Konfiguration ist ungültig – nichts geändert. Inhalt: $TMP_CF"
  exit 1
fi
install -m 644 "$TMP_CF" "$CADDYFILE"
rm -f "$TMP_CF"
systemctl enable caddy >/dev/null 2>&1 || true
systemctl restart caddy

if [ "$MODE" = "http" ]; then
  IP="$(hostname -I | awk '{print $1}')"
  echo
  echo "Fertig. DawnTune läuft auf http://$IP:$PORT"
  echo "Wichtig: WebHID braucht HTTPS – im Reverse-Proxy (z. B. Nginx Proxy Manager) eine HTTPS-Domain auf diesen Port zeigen lassen."
  exit 0
fi

echo "==> Interne CA"
ROOT=/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
for _ in $(seq 1 30); do [ -f "$ROOT" ] && break; sleep 1; done
[ -f "$ROOT" ] || { echo "Caddy hat keine CA erzeugt ($ROOT fehlt) – journalctl -u caddy prüfen."; exit 1; }
cp "$ROOT" "$CA_DIR/dawntune-ca.crt"
chmod 644 "$CA_DIR/dawntune-ca.crt"
FP="$(openssl x509 -in "$ROOT" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2 || true)"

echo
echo "Fertig. DawnTune ist erreichbar unter:"
for h in $HOSTS; do echo "   https://$h/"; done
echo
echo "Einmalig auf jedem PC, der DawnTune nutzt, die CA als vertrauenswürdig installieren:"
for h in $HOSTS; do echo "   http://$h/dawntune-ca.crt"; break; done
echo "   Windows: Datei öffnen → Zertifikat installieren → Lokaler Computer →"
echo "            „Vertrauenswürdige Stammzertifizierungsstellen“ → Chrome/Edge neu starten."
[ -n "$FP" ] && echo "   SHA-256-Fingerabdruck zum Vergleichen: $FP"
