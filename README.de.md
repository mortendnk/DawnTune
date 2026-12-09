# DawnTune

[English](README.md) · **Deutsch**

Lokaler EQ-Controller für den **Moondrop Dawn Pro 2** (USB `35D8:011D`, Name `DAWN PRO2`): 8-Band-PEQ lesen und schreiben, Pre-Gain, eingebaute Profil-Datenbank (alle AutoEq-Modelle, auf 8 Filter neu optimiert), eigene Target-Kurven mit Live-Retarget. Kein Account, keine Cloud, kein Backend.

Eine Codebasis (TypeScript, Svelte 5) für zwei Ziele:

- **Desktop:** Web-App mit WebHID in Chrome oder Edge, als PWA installierbar
- **Android:** Capacitor-App mit eigenem Kotlin-USB-Plugin

> Die Variante `DAWN PRO 2` (mit Leerzeichen, WalkPlay-Protokoll) wird erkannt, aber nicht unterstützt.

---

## Desktop starten (Windows, Chrome/Edge)

Voraussetzung: Node.js 22 oder neuer.

```bash
npm install
```

```bash
npm run dev
```

Dann <http://localhost:5173> in **Chrome oder Edge** öffnen (WebHID braucht einen Secure Context; `localhost` zählt).

1. Dawn Pro 2 einstecken, einmal **„Gerät koppeln“** klicken und im Dialog den Moondrop-Eintrag wählen. Danach verbindet die App bei jedem Start automatisch.
2. Am Gerät **Custom-EQ aktivieren**: beide Lautstärketasten 2 s halten, bis die LED orange leuchtet. Nach jedem Einstecken ist es laut Moondrop wieder aus.
3. Kopfhörer tippen (z. B. `dt 700`), **Enter**. Das Profil wird nach 400 ms gesendet und zurückgelesen. Grüner Punkt oben = „auf Gerät = angezeigt“.

Ohne Gerät: **„Mock“** startet ein simuliertes Gerät. Die Oberfläche gibt es auf Deutsch und Englisch (folgt der Browsersprache, umschaltbar über **DE/EN** oben rechts).

**Pegel:** Der große Regler senkt den Pegel digital über den Pre-Gain des Geräts. Beim Ziehen wirkt er sofort; 1,5 s nach dem Loslassen wird einmal gespeichert, damit er ein Abstecken überlebt.

**Zurücksetzen:** „Zurücksetzen“ im Profilbereich stellt alle Bänder auf 0 dB, Preamp und Pegel auf 0 dB und schreibt das aufs Gerät (rückgängig mit Strg+Z). „App-Daten löschen“ im ⌗-Panel entfernt eigene Profile, Targets, Verlauf und Einstellungen.

**Custom-EQ:** Ob er aktiv ist (LED orange), kann die App nicht auslesen, und nach jedem Einstecken ist er aus. Die Statuszeile erinnert daran („LED orange?“).

### Auf einem Heimserver betreiben (Proxmox-LXC)

In der Proxmox-Shell (Weboberfläche → Node → **Shell**), beim ersten Mal:

```bash
CREATE=1 bash -c "$(curl -fsSL https://raw.githubusercontent.com/mortendnk/DawnTune/main/deploy/lxc/pve-deploy.sh)"
```

Für Updates dieselbe Zeile ohne `CREATE=1`. Sie lädt das neueste Release, prüft die Prüfsumme und aktualisiert den
vorhandenen Container; der Modus (HTTPS oder HTTP hinter einem Reverse-Proxy) bleibt erhalten. Ohne `CREATE=1` legt sie
nie einen Container an. Vom PC mit Quellcode macht `npm run deploy:pve -- <IP-des-Proxmox-Hosts>` dasselbe mit einem
lokalen Build.

Nur das Paket bauen:

```bash
npm run package:web
```

Das erzeugt `release/dawntune-web-<version>.tar.gz` mit der gebauten App und `install.sh`. Das Skript richtet in einem
Debian-/Ubuntu-Container Caddy mit **HTTPS** ein (interne CA; WebHID funktioniert nur über HTTPS). Schritt-für-Schritt-Anleitung
für Container, Installation, CA-Import unter Windows und Betrieb hinter einem vorhandenen Reverse-Proxy:
[`deploy/lxc/README.md`](deploy/lxc/README.md).

### Als App installieren (PWA)

```bash
npm run build
```

```bash
npx serve dist
```

Die angezeigte `localhost`-Adresse in Chrome/Edge öffnen und über das Installieren-Symbol in der Adressleiste installieren. DawnTune startet dann in einem eigenen Fenster und funktioniert offline.

### Bedienung

| Taste | Funktion |
|---|---|
| `/` | Suche |
| `Enter` | Profil wählen und senden |
| `1`–`8` | Band wählen |
| `←` `→` | Frequenz (mit `Shift` grob) |
| `↑` `↓` | Gain ±0,1 dB (mit `Shift` ±1 dB) |
| `[` `]` / Mausrad am Bandpunkt | Q |
| `Strg+Z` / `Strg+Y` | Rückgängig / Wiederholen |
| `Strg+S` | Senden |

Bandpunkte lassen sich in der Kurve ziehen (Frequenz/Gain); auf Touch ändert ein Zwei-Finger-Pinch das Q. Unter **Importieren** liest die App AutoEq-CSV, squig.link- und REW-Exporte (als Target oder Messung), GraphicEQ sowie PEQ-Dateien (AutoEq `ParametricEQ.txt`, Equalizer APO, JSON). Mehr als 8 Filter werden auf 8 neu gefittet. **Backup** sichert eigene Profile und Targets als eine JSON-Datei. Das Debug-Panel (⌗) zeigt jeden gesendeten und empfangenen Frame als Hexlog.

---

## Android: APK installieren

1. `DawnTune-release.apk` aufs Handy kopieren (oder per `adb install DawnTune-release.apk`).
2. Installation aus unbekannten Quellen für den Dateimanager bzw. Browser erlauben und die APK öffnen.
3. Dawn Pro 2 einstecken. Android fragt, ob DawnTune geöffnet werden soll: **„Immer für dieses Gerät verwenden“** anhaken und bestätigen. Danach öffnet das Einstecken die App ohne Dialog, und sie liest sofort das aktive Profil.

Solange die App im Vordergrund ist, belegt sie das HID-Interface; die Lautstärketasten am Dongle wirken dann nicht. Im Hintergrund gibt die App das Interface frei.

### APK selbst bauen

Voraussetzungen: JDK 21, Android SDK (`platforms/android-36`, `build-tools/35.0.0`, `platform-tools`), `android/local.properties` mit `sdk.dir=…`.

Einmalig einen Signaturschlüssel anlegen (Passwort selbst wählen und gut aufbewahren; ohne denselben Schlüssel lassen sich spätere Versionen nicht über die alte installieren):

```bash
keytool -genkeypair -v -keystore android/dawntune-release.jks -alias dawntune -keyalg RSA -keysize 4096 -validity 10000
```

Dann `android/keystore.properties` anlegen (nicht einchecken; ist in `.gitignore`):

```properties
storeFile=dawntune-release.jks
storePassword=DEIN_PASSWORT
keyAlias=dawntune
keyPassword=DEIN_PASSWORT
```

Bauen:

```bash
npm run android:release
```

Ergebnis: `android/app/build/outputs/apk/release/app-release.apk`. Ohne `keystore.properties` entsteht eine unsignierte APK, die sich nicht installieren lässt; zum Testen reicht dann `cd android && gradlew assembleDebug`.

Gerät direkt vom PC prüfen (Dongle am PC, schreibt Testprofile und stellt danach den Ausgangszustand byte-genau wieder her):

```bash
npx tsx tools/device-cli.ts selftest
```

Kotlin-Unit-Tests (gemeinsame Testvektoren mit der Web-App):

```bash
npm run android:test
```

---

## Entwicklung

```bash
npm test
```

```bash
npm run check
```

```bash
npm run lint
```

| Ordner | Inhalt |
|---|---|
| `src/core` | Protokoll-Codec, Allowlist, Biquad-Mathematik |
| `src/transport` | `HidTransport`-Interface; WebHID, Android, Mock |
| `src/device` | Session (Queue, Request/Reply, Write mit Read-back), Verbindung, Hexlog |
| `src/opt` | 8-Filter-Optimierer (Web Worker) |
| `src/db`, `public/db` | Profil-DB: Laden, Suche, erzeugte Daten |
| `src/io` | Import von Kurven und PEQ-Dateien |
| `src/ui`, `src/app` | Oberfläche und App-Zustand |
| `src/i18n` | Übersetzungen (`en.ts` ist die Referenz, `de.ts`) |
| `android/` | Capacitor-Projekt, `usb/UsbHidPlugin.kt`, `usb/DawnAllowlist.kt` |
| `tools/build-profiles.py` | Profil-Pipeline |
| `tools/device-cli.ts` | Gerät direkt vom PC testen (node-hid, gleiche Session und Allowlist): `info`, `read`, `backup`, `restore`, `write-test`, `pregain`, `monitor` |
| `research/device-runs` | Logs und Backup der Gerätetests vom 14.11.2026 |
| `tests/vectors` | Testvektoren (Hub-Mitschnitt, Read-Log, Allowlist) für TS und Kotlin |

### Profil-DB neu erzeugen

Braucht AutoEq als Referenz in `ref/AutoEq` (Sparse-Checkout `measurements targets autoeq dbtools` plus `results/crinacle/**/*GraphicEQ.txt`) und eine Python-Umgebung mit numpy, scipy, matplotlib, pillow, tabulate, pyyaml, tqdm:

```bash
python -m venv tools/.venv
```

```bash
tools/.venv/Scripts/python -m pip install numpy scipy matplotlib pillow tabulate pyyaml tqdm
```

```bash
tools/.venv/Scripts/python tools/build-profiles.py
```

Dauer etwa 2 Minuten. Details und Abweichungen von AutoEq stehen in [`docs/PLAN.md`](docs/PLAN.md).

---

## Sicherheit

Siehe auch [`SECURITY.md`](SECURITY.md).


- Jeder Frame passiert vor dem Senden eine **Allowlist** (`src/core/allowlist.ts`, auf Android zusätzlich `DawnAllowlist.kt`). Flash löschen (`01 05`), Firmware (`01 FF`), Flash-Reset (`01 17`), Offset-Save (`01 04`) und Report `0x54` sind namentlich gesperrt.
- Geschrieben wird nur auf EQ-Index 7 oder 9 (Custom-PEQ). Auf einem Werkspreset sendet die App nichts.
- Nach jedem Write werden alle 8 Bänder zurückgelesen und Byte für Byte verglichen.

## Lizenz und Quellen

Apache-2.0, siehe `LICENSE`, `NOTICE` und `THIRD_PARTY_NOTICES.md`. Protokoll und Testvektoren basieren auf [Contour](https://github.com/Chronosauros/contour) (Apache-2.0) und [devicePEQ](https://github.com/jeromeof/devicePEQ) (0BSD), die Profil-Datenbank auf [AutoEq](https://github.com/jaakkopasanen/AutoEq) (MIT). Moondrop und Dawn Pro 2 sind Marken ihrer Inhaber; DawnTune ist inoffiziell.
