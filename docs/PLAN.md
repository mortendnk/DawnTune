# DawnTune – Plan

> **Note (English):** This is the original development plan and progress log, kept in German as it was written.
> It documents protocol findings, device tests (T1–T6), the profile pipeline and deviations from AutoEq.
> For usage see the [README](../README.md).

Verbindliche Spezifikation: [`TASK.md`](TASK.md). Dieser Plan wird mit Häkchen fortgeschrieben.
Referenzen liegen in `./ref` (nicht im Build, per `.gitignore` ausgeschlossen). Bei Abweichungen gilt Contour.

| Referenz | Commit | Lizenz |
|---|---|---|
| Chronosauros/contour | `95d592d` (12.11.2026) | Apache-2.0 (NOTICE übernehmen) |
| jeromeof/devicePEQ | `0617f38` (26.08.2026) | 0BSD |
| jaakkopasanen/AutoEq | `7ae0f56` (20.07.2025), Sparse: `measurements targets autoeq dbtools` | MIT |

---

## Erkenntnisse aus den Referenzen (vor dem Code festgehalten)

**Anzeige-Abtastrate:** Contour hat gemessen, dass der Dawn die Register bei der Stream-Rate spielt (48 kHz passt, 96 kHz verfehlt LP um 10.8 dB). Anzeige/Optimierer rechnen daher bei 48 kHz, die Gerätebytes bei 96 kHz.

**Protokoll (Contour `MoondropCodec.kt`, `MoondropSession.kt`, `PROTOCOL.md` §Dawn Pro 2, `devices/moondrop-dawn-pro-2.json`)**
- Match: `35D8:011D` **und** USB-Name exakt `DAWN PRO2`. `DAWN PRO 2` (mit Leerzeichen) = WalkPlay, nicht matchen.
- Report `0x4B`, 63 Byte Payload in beide Richtungen (Deskriptor im Contour-Testordner). `0x54` nie, `0x03` ignorieren.
- Reads: `80 0F 00` (Index `d[3]`, `d[2]` muss 0 sein), `80 09 18 00 i 00` (Antwort `d[2]=0x18`, `d[4]=i`, `d[5..6]=0`, Bank `d[35]` = aktiver Index), `80 03` (Global Gain s16 `d[3..4]`), `80 23 00` (Pre-Gain, Antwortlayout am Gerät **unbewiesen** → best effort), `80 0C` (Firmware: ASCII ab `d[3]`, Nullen weg).
- Lesereihenfolge Contour: Index, 8 Bänder, Global Gain, Index nochmal (muss gleich sein), optional Pre-Gain.
- Write = Hub „Write Cfg“: `01 0F 01 07` (160 ms) → 8× Band `01 09 21 00 i 00 00 …` Bank-Tag **07** (je 35 ms) → `01 0A 04 00 00 FF FF` (60 ms) → `01 23 02 lo hi` (65 ms, nur wenn Pre-Gain gegeben) → `01 03 02 lo hi` = zuvor gelesener Rohwert (65 ms) → `01 01 00` (200 ms). Danach Read-back, Bank im Read = aktiver Index (9 beim Testgerät).
- Gate: nur schreiben, wenn aktiver Index ∈ {7, 9}.
- Read-back-Vergleich: Typ, Freq, Q8, Gain8, Bank **und** die 20 Koeffizientenbytes.
- Biquad: WalkPlay `computeIir` (RBJ, 96 kHz, Shelves in Slope-Form `sqrt((A+1/A)(1/Q−1)+2)`), Rundung `jsRound = floor(x+0.5)` für b0..b2, `−jsRound(−x)` für −a1/−a2, Q30-Überlauf → ablehnen. LP/HP: eigenes RBJ-LP/HP, Gain-Register 0. Freq-Register = `trunc(round(f))`, Q-Register = `round(Q·(√2 bei Shelf)·256)`, Biquad aber mit **ungerundetem, unskaliertem** Q.
- Neutralband: PK 0 dB Q 0.707 auf `20, 60, 200, 600, 1400, 5400, 14000, 20000` Hz.
- Allowlist Contour: Reads `0F 09 03 23 0C`; Writes `09` (37 Byte, Len 0x21), `0A` exakt Commit, `23`/`03` (Len 2, 5 Byte), `0F` (Len 1, 4 Byte), `01 01 00` exakt. `05`, `FF`, `04`, `17` namentlich verboten.
- Testvektoren: Hub-Mitschnitt „Write Cfg“ (13 Frames, `NativeFamilyTest.kt` `hubFlatWriteCfg`), echter Read-Log `dawn-pro-2-read-103434.log` (11 Frames, Bank 9), Shelf-Q-Register (`MoondropShelfQTest`: LS 0.71 → 257, HS 1.0 → 362, PK/LP/HP 0.71 → 182), `01 23 02 00 fd` (−3 dB), `01 03 02 80 fa` (Global −5.5 dB).
- Contour-Abweichung zu TASK.md: Contour liest Firmware mit `80 0C` (2 Byte); TASK.md identisch. Global-Gain-Read `80 03` ohne Nullbyte – übernehmen.

**devicePEQ `moondropUsbHidHandler.js`:** Len `0x18` beim Schreiben, Enable pro Band, Clear-Flash/Reset `0x05`/`0x17`, LED/DAC-Befehle → alles **nicht** übernehmen (Contour maßgeblich).

**AutoEq**
- 61 Targets in `targets/`; Quelle→Target-Zuordnung steht in `dbtools/create_webapp_data.py` (`recommended`) – wird geparst, nicht geraten.
- `PEQ_CONFIGS['8_PEAKING_WITH_SHELVES']` = LS 105/0.7 + HS 10k/0.7 + 8 PK, `min_std 0.008` → wir nehmen 6 PK.
- **crinacle-Rohmessungen fehlen** im Repo (nur `name_index.tsv`); die Messkurve steckt aber in `results/crinacle/**/<name>.csv` (Spalte `raw`). → für crinacle gezielt diese CSVs auschecken.
- **Shelf-Modell unterscheidet sich:** AutoEq rechnet Shelves in der Q-Form (`alpha = sin/(2Q)`), das Gerät spielt Slope-Form (S = beabsichtigtes Q). Fit daher mit dem Gerätemodell, sonst stimmt die gespielte Kurve nicht.

---

## Meilensteine

### M0 – Referenzen & Plan
- [x] Contour, devicePEQ, AutoEq (sparse) nach `./ref` geklont
- [x] Protokoll-, Codec-, DSP-, Test- und AutoEq-Dateien gelesen
- [x] PLAN.md, Git-Repo, `.gitignore` (ref/, node_modules, dist, android/build)

### M1 – Projektgerüst (a)
- [x] Vite 8 + TypeScript 6 strict + Svelte 5 (`src/core`, `src/ui`; weitere Ordner bei Bedarf)
- [x] Vitest, ESLint (flat config, typescript-eslint, svelte), svelte-check
- [x] PWA: Manifest, Service Worker (vite-plugin-pwa), SVG-Icon (PNG-Icons folgen mit der UI)
- [x] LICENSE (Apache-2.0), NOTICE, THIRD_PARTY_NOTICES

### M2 – Protokoll-Codec (b) – `src/core/`
- [x] `dsp.ts`: RBJ PK/LS/HS(Slope)/LP/HP @96 kHz, Frequenzgang auf Gitter (cos-Cache), `jsRound`, `toInt32`
- [x] `codec.ts`: Frame-Builder (Reads, Band, Commit, Gains, Select, Save), Parser (Index, Band, Gain, Version), `planFor` mit Grenzprüfung, `writeSteps` mit Pacing, `matches` für Read-back
- [x] `allowlist.ts`: `requireSendable(reportId, payload)` – einzige Pforte vor jedem `sendReport`; Report-ID ≠ 0x4B wird abgelehnt
- [x] Golden-Tests byte-genau: Hub-Write-Cfg-Sequenz, Read-Log-Replay, Shelf-Q-Register, Gain-Frames, Q30-Überlauf/Shelf ohne reelle Lösung abgelehnt, verbotene Frames (`01 05 01 04`, `01 FF`, `01 17`, `01 04`, Report `0x54`, unbekannte OP/CMD) abgelehnt
- [x] Koeffizienten bit-genau: Hub und Gerät rechnen f64 @96 kHz mit dem **ungerundeten Eingabe-Q** (0.71, 0.707, 0.8, 2), nur das Register ist gerundet. Mit Register/256 als Q passen sie nicht. Eingabewerte in `tests/vectors/dawn-pro-2.json`; die komplette Hub-Sequenz entsteht aus ihnen byte-genau.
- [ ] ~~Zusätzliche Vektoren aus Contours `:core:test`~~ – entfällt, die echten Mitschnitte decken Frames und Koeffizienten ab

### M3 – Transport & Session (c)
- [x] `HidTransport`-Interface `{ open(), send(reportId, payload), onReport(cb), close() }` + Adapter-Interface für spätere WalkPlay-Variante (nicht implementiert)
- [x] `WebHidTransport`: Filter VID 0x35D8, Name-/PID-Check, Logging von productName/productId/collections (Abschnitt 0), `getDevices()` + `connect`/`disconnect`-Events
- [x] `MockTransport`: simuliert Bänke 7/9 + Werkspreset, speichert Writes in aktive Bank (Verhalten Testgerät), Pre-/Global-Gain, Fehlerinjektion
- [x] `DawnSession`: serialisierte Command-Queue, Request/Reply mit 1 s Timeout, Match `d[0]==0x80 && d[1]==CMD`, Pacing, Read-/Write-/Read-back-Ablauf, Index-Gate 7/9
- [x] Debug-Panel: TX/RX-Hexlog (Zeitstempel, Richtung, Report-ID, Klartext-Deutung), Kopieren/Export, Bandtabelle; Test-Write nur im Mock
- [x] Session-Tests gegen Mock (Hub-Reihenfolge, Werkspreset-Gate, Gerät speichert nicht, Backup byte-genau, Serialisierung, Timeout)

### M4 – Profil-Pipeline (d) – `tools/build-profiles.py`
- Umgebung: `autoeq` 4.1.2 verlangt Python < 3.12, installiert ist nur 3.15 → venv `tools/.venv` mit aktuellem numpy/scipy, AutoEq-Code direkt aus `ref/AutoEq` (läuft ohne Änderung). `All Harman Targets.csv` ist eine Sammeltabelle → 60 Einzel-Targets.
- `index.json` hat ein 8. Feld `recommended` (1/0) zusätzlich zu den 7 aus TASK.md.
- [x] AutoEq-Messungen (6815 CSV) + crinacle-`results/**/GraphicEQ.txt` (2036) einlesen; Formfaktor/Rig aus der Ordnerstruktur. crinacle hat in AutoEq **keine** Rohmessung und auch keine Ergebnis-CSV: Fit gegen AutoEqs GraphicEQ (auf Mittelwert 200 Hz–5 kHz = 0 verschoben), Messung = Target − EQ, Flag `approx`
- [x] Hersteller normalisieren (`dbtools/manufacturers.tsv` + Aliasliste), Varianten in Klammern, Duplikate zusammenführen
- [x] Target pro Quelle/Form/Rig aus `create_webapp_data.py` `recommended` (Fallback: rigless → 5128 → Earbud→In-Ear → Formfaktor; gezählt in meta.json)
- [x] Equalization-Kurve mit `autoeq` (Glättung, Treble-Limit wie AutoEq), Fit auf 8 Filter (LS 105 + HS 10k + 6 PK, ±12 dB, Q 0.1..6) **mit Slope-Shelf-Modell @96 kHz** (AutoEq-Shelfklassen gepatcht)
- [x] Quellenpriorität oratory1990 > crinacle > Rtings > Innerfidelity > Rest → `recommended`, Rest als Varianten
- [x] Ausgabe `public/db/index.json`, `public/db/p/<id>.json` (8 Filter, Preamp, Messung 128 Punkte), `public/db/targets/*.json` (61)
- [x] Prüfung `tests/db.test.ts`: 8851 Profile / 5961 Modelle, „dt 700“ → DT 700 Pro X mit 3 Varianten (oratory1990 empfohlen), **jedes** Profil passiert `planFor` ohne Grenzverletzung; Statistik in `meta.json` (Fit-Fehler Median 0.33 dB, P95 0.68 dB bis 10 kHz)
- [x] **Q30-Grenze:** HS 10 kHz S 0.7 ist nur bis **+6.0 dB** kodierbar (b0/b1 > 2). Ohne Begrenzung wären 695 Profile (8 %) nicht sendbar gewesen. Fit begrenzt HS-Gain darauf, danach Prüfung jedes Filters mit der Geräte-Mathematik (1 Profil nachträglich abgesenkt). Contour schickt solche Werte bei Max/TRN „gewrappt“, beim Dawn lehnt es ab → wir lehnen ab (TASK.md).

### M5 – UI (e) – Abschnitt 6/7
- [x] Ein Screen: Statuszeile, große Kurve (SVG, log-f, ±15 dB), Suche + Bandtabelle; dunkel/hell; Inter/Geist, tabular nums
- [x] Auto-Connect, Suchfeld fokussiert, Fuzzy-Suche gruppiert nach Formfaktor, Enter = Auswahl + Auto-Send (400 ms Debounce) + Read-back
- [x] Recent-Chips (5), Tastatur (`/`, `1..8`, Pfeile, Shift, Ctrl+Z, Ctrl+S), Bänder ziehen, Mausrad/Pinch = Q
- [x] Status grün/gelb, Werkspreset-Warnung, einmaliger Custom-EQ-Hinweis
- [x] Target-/PEQ-Import (AutoEq CSV, squig, REW, ParametricEQ.txt, EAPO, Wavelet/Poweramp), >8 Filter → Refit
- [x] Optimierer in TS (AutoEq-Startwerte + LM/Nelder-Mead, Gewichtung, Treble-Glättung) im Web Worker, < 300 ms; Bass/Tilt/Treble-Regler, Auto-Preamp
- [x] IndexedDB (eigene Profile, Targets, Recents, Einstellungen), Backup-Export/Import
- [x] Pegelregler (§3): Offset auf den Profil-Preamp, Gerät bekommt Pre-Gain = Preamp + Pegel. Standard flash-schonend (500 ms Ruhe → eine Hub-Sequenz mit Save); Option „live“ sendet nur `01 23` ohne Save (erst nach positivem T5 einschalten). Am Mock geprüft: 5 Reglerbewegungen → 1 Write; live → nur `01 23`, keine Duplikate.
- Umsetzungsnotizen M5:
  - Optimierer: ~10 ms pro Fit (Median), RMS 0.29 dB gegen die eigene EQ-Kurve; HS-Grenze +6.0 dB wie Pipeline; Q30-Prüfung jedes Filters
  - Shelf-Import aus EAPO/AutoEq (Q-Form) wird exakt in Slope-Form umgerechnet (`shelfQToSlope`, Test auf identischen Betragsgang)
  - Mausrad = Q nur im Umkreis von 40 px um einen Bandpunkt (sonst scrollt die Seite); Pinch = Q auf Touch
  - Handy-Reihenfolge: Suche → Kurve → Bandliste → Target/Profil
  - A/B „Flat halten“ weggelassen: jeder Write endet mit `01 01 00` (Flash), nicht flash-schonend (TASK.md §6)
  - Poweramp-JSON mit numerischen Typcodes: Typ unbekannt → PK + Warnung (Codes unbelegt)

### M6 – Android (f)
- [x] Capacitor 8, `npx cap add android`, Min SDK 26, DB als Asset (über `cap sync`)
- [x] Kotlin-Plugin `UsbHid` nach Contour `HidTransport.kt`: Interface 0 claimen, SET_REPORT/Interrupt-OUT, Interrupt-IN-Lesethread, Filter 0x4B, **eigene Allowlist im Kotlin-Code**
- [x] `USB_DEVICE_ATTACHED` + `device_filter.xml` (35D8:011D); Interface wird bei App-Pause freigegeben (Lautstärketasten), bei Rückkehr neu geöffnet
- [x] Gemeinsame Vektoren `tests/vectors/allowlist.json` + Hub-Mitschnitt im Kotlin-Unit-Test (`DawnAllowlistTest.kt`); die Frames selbst erzeugt auf beiden Plattformen derselbe TS-Codec
- [x] Toolchain: Temurin JDK 21 (winget), Android-Kommandozeilen-Tools in `~/Android/Sdk` (nicht `AppData/Local`: dort wird für die Desktop-App virtualisiert), Pakete `platforms/android-36`, `build-tools/35.0.0`, `platform-tools` (Lizenz vom Nutzer angenommen). Gradle-Distribution per curl vorgeladen (Wrapper-Download brach beim GitHub-Redirect ab), SHA-256 geprüft.
- [x] Kotlin-Unit-Tests grün (`DawnAllowlistTest`: 56 erlaubte, 37 verbotene Frames, Hub-Sequenz gerahmt)
- [x] Debug-APK baut (11,9 MB, alle 8851 Profile als Asset)
- [x] Signierte Release-APK per `./gradlew assembleRelease` (10,7 MB, APK Signature v2, Zertifikat `CN=DawnTune`, SHA-256 `1f5041d9…f7db902155`). Keystore `android/dawntune-release.jks` + `android/keystore.properties` liegen nur lokal (gitignored) – sichern!

### M7 – Abschluss
- [x] README: Start Desktop (dev, build, PWA) und APK-Installation, APK-Build, Keystore, DB-Neubau
- [x] Eigene Icons (PWA-PNGs, Favicon, Android-Launcher adaptiv, Splash) aus `tools/make-icons.mjs`
- [x] Global Gain im Infobereich (§3), Formfaktor-Chip „Over-Ear“ (§4), Suchranking für Kurzeingaben (Treffer ohne Leerzeichen > Tippfehler, verbreitete Modelle leicht bevorzugt)
- Akzeptanzkriterien Abschnitt 9:
  - [x] Kaltstart → Profil aktiv: Auto-Connect, Suche fokussiert, 2–4 Buchstaben + Enter, Auto-Send (Mock geprüft; „hd65“ → HD 650, „dt 7“ → DT 770 Pro, „aria“ → Moondrop Aria)
  - [x] Read-back nach jedem Write: Register + 20 Koeffizientenbytes verglichen (Q8.8-genau)
  - [x] Allowlist vor jedem sendReport (TS + Kotlin), Unit-Tests mit verbotenen Frames
  - [x] Golden-Tests byte-genau gegen Contours Mitschnitte
  - [x] Profil-DB vollständig (8851), „dt 700“ → DT 700 Pro X mit 3 Varianten
  - [x] Target-CSV-Import → 8-Band-Fit in 14 ms
  - [x] Mock-Modus, Debug-Panel mit TX/RX-Hexlog
  - [~] Android: Einstecken öffnet die App (Intent-Filter umgesetzt, **am Gerät ungeprüft**), gleiche Frames (gemeinsamer Codec + Vektoren), `assembleRelease` baut
  - [x] Am echten Dawn Pro 2: T1–T5 bestanden (siehe Gerätetests)

---

## Gerätetests (14.11.2026, Dawn Pro 2 FW 1.5 am PC, `tools/device-cli.ts` über node-hid, Logs in `research/device-runs/`)
- [x] **T1 Variante:** „DAWN PRO2“, 35D8:011D, Interface 0, Usage Page 0x0C → native Variante. Firmware-Antwort `80 0C 00 31 2E 35` = „1.5“ (erstes belegtes Antwortformat).
- [x] **T2 Lesen:** EQ-Index 9 (Custom-PEQ), 8× PK 0 dB Q-Reg 182 auf 20/54/144/386/1036/2779/7455/20000 Hz, Global 0 dB, Pre-Gain `80 23 02 00 00`. Kompletter Read ≈ 90 ms, Antworten nach ≈ 4 ms. Backup: `research/device-runs/backup-original.json`.
- [x] **T3 Custom-EQ-Schalter:** Tastenkombi orange → rot ändert **keinen** Lesewert (Index, Bänder, Global, Pre-Gain identisch). Zustand per HID nicht lesbar → Hinweis in der UI (Banner + „LED orange?“-Chip). Kein Write-Experiment.
- [x] **T4 Write:** Hub-Sequenz (13 Frames, Tag 07) landet in Bank 9, Read-back byte-genau inkl. Koeffizienten, Pre-Gain −4,5 dB als `80 FB` gelesen (Format belegt), 1,2 s inkl. Reads. **Überlebt Abstecken.**
- [x] **T5 Pre-Gain einzeln:** `01 23 02 00 FA` ohne Save → Register sofort −6 dB (unabhängig zurückgelesen), Bänder unverändert. **Flüchtig:** nach Abstecken wieder der gespeicherte Wert (−4,5 dB). Hörbarkeit nicht gemessen (kein Mikrofon). → Pegelregler: live per `01 23`, 1,5 s nach dem Loslassen eine volle Sequenz mit Save.
- [x] Ursprungszustand danach per `restore` byte-genau wiederhergestellt (Pre-Gain 0 dB, flach).
- [ ] Android am Handy (Einstecken öffnet App, gleiche Abläufe) – vom Nutzer
- [ ] Akustisch: wirkt `01 23` sofort hörbar? (vom Nutzer, beim Ziehen des Pegelreglers)

## Produktionsreife (14.11.2026)
- [x] Review-Runde 1 (unabhängiger Reviewer, 11 Befunde, alle behoben): gesendeter Stand als Write-Bestätigung, Geräte-Read überschreibt keine ungesendete Arbeit, Sequenznummern gegen überholte Fits/Ladevorgänge, Pegel während Writes, kein Doppel-Connect, Android gibt USB bei Pause erst nach 1,5 s Ruhe frei, deaktivierte Bänder neutral, T5-Status
- [x] Eigene Funde: Export/Teilen und Zwischenablage auf Android (Capacitor Filesystem/Share/Clipboard), EAPO-Export mit korrekt umgerechnetem Shelf-Q, Eingabefeld statt prompt(), Safe-Area + dunkle Systemleisten, Kurzformen der Filtertypen auf schmalen Bildschirmen, Enter vor DB-Laden, kein Autofokus auf Touch
- [x] Prüfrunde 1: 164 Unit-Tests, Typen, Lint, Build, Kotlin-Tests, Geräte-Selbsttest am Dongle (Testprofil, Grenzwerte −18/+12 dB, Q 0.1/10, LP/HP, HS +6 dB, Pre-Gain einzeln, byte-genaue Wiederherstellung), Browser mit Mock
- [x] Android-Emulator (API 36, Pixel 7): App startet, Safe-Area/Systemleisten korrekt, Plugin `list()` ohne USB fehlerfrei, Mock-Ablauf Suche → Enter → Senden → grün
- [x] Review-Runde 2 (zweiter unabhängiger Reviewer: Fixes aus Runde 1 bestätigt, 12 neue Befunde, alle behoben): `unsent` wird bei Synchronität gelöscht (No-op-Geste überschreibt kein extern geändertes Gerät), Android-Plugin mit Sitzungsnummer und Lock (kein Schließen einer neuen Sitzung, kein Senden auf geschlossener Verbindung), Verbindungsaufbau mit 15-s-Sperrzeit, PWA precacht DB-Index/Meta/Targets (Offline beim ersten Start), Fit-Eingaben validiert (kein NaN), Worker-Fehler abgefangen, Import-Status ehrlich, Suche/Pfeiltasten, Pinch bleibt beim gewählten Band, Klick ohne Bewegung erzeugt keinen Undo-Eintrag, Export-Abbruch abgefangen
- [x] Prüfrunde 2: 166 Unit-Tests, Typen, Lint, Build, Kotlin-Tests, Debug- und Release-APK, Geräte-Selbsttest am Dongle **zweimal** hintereinander bestanden, Release-APK im Emulator (Start, Mock, Suche → Senden → grün, Hintergrund/Rückkehr ohne Absturz)
- [x] Am Handy mit echtem Dongle (Nutzer, 14.11.2026): Erkennung, Suche, Auswahl und EQ funktionieren
- [x] Reset-Funktion (Nutzerwunsch): EQ flach inkl. Preamp/Pegel mit Rückfrage und Undo; App-Daten löschen im Debug-Panel
- [x] Web-Deploy für Proxmox-LXC: `npm run package:web` → Tarball mit `install.sh` (Caddy, HTTPS über interne CA, CA-Download, Cache-Header, Update-fähig, HTTP-Modus für vorhandenen Reverse-Proxy), `deploy/lxc/README.md`. Geprüft: Skriptsyntax, erzeugte Konfiguration beider Modi, Paket ausgeliefert → Service Worker aktiv, Offline-Suche bei gestopptem Server. **Nicht geprüft:** echter Lauf in einem LXC und mit Caddy (lokaler Caddy-Download wurde von der Berechtigungsprüfung abgelehnt); das Skript validiert die Konfiguration vor dem Ersetzen.
- [x] `npm run deploy:pve -- <host>`: Paket bauen, per scp auf den PVE-Host, `pve-deploy.sh` legt Container `dawntune` an (nur mit `CREATE=1`; Template, freie ID, Speicher automatisch) oder aktualisiert ihn. Geprüft: Syntax, Paketbau, Fehlerpfad bei unerreichbarem Host, realer Proxmox-Host (HTTPS mit interner CA sowie HTTP-Modus hinter Nginx Proxy Manager mit gültigem Zertifikat). Ein Fehler im Deploy-Skript (umbenannter Hostname nicht erkannt + pipefail/SIGPIPE) hatte einen zweiten Container angelegt; Skript korrigiert (Neuanlage nur mit CREATE=1, ID gemerkt).
- Version 1.0.1 (Android versionCode 2)
- [x] Öffentliches Repo: Code/Doku auf Englisch, Oberfläche EN/DE (`src/i18n`), CONTRIBUTING/SECURITY
- [x] Update wie bei TouchHub: Einzeiler in der Proxmox-Shell lädt das GitHub-Release (`dawntune-web.tar.gz`, SHA-256, sigstore), `install.sh` merkt sich Modus/Port/Hosts; Release-Workflow bei Tag `v*`, CI-Workflow
- Version 1.1.0 (Android versionCode 3)
- [x] 1.1.1: Erkennung des HTTP-Modus alter Installationen sprachunabhängig (Header war vor 1.1.0 deutsch; 1.1.0 hatte Container auf HTTPS umgestellt)
- Version 1.1.1 (Android versionCode 4)

## Risiken
| Risiko | Gegenmaßnahme |
|---|---|
| Falscher Frame zerstört Gerätezustand | Allowlist als einzige Sendepforte (TS + Kotlin), Unit-Tests, Mock zuerst, keine neuen Writes ohne Rückfrage |
| Pre-Gain-Antwortlayout unbewiesen | best effort lesen, Rohbytes im Debug-Panel; T2 klärt |
| Flash-Verschleiß durch Auto-Send | Debounce 400 ms, nur bei Änderung senden, Pegelregler erst nach T5 |
| Gerät auf Werkspreset | Index-Gate 7/9, UI-Hinweis, nichts senden |
| Shelf-Konvention AutoEq ≠ Gerät | Fit mit Gerätemodell (Slope-Form, Register ×√2) in Pipeline und TS |
| crinacle-Rohdaten fehlen (auch keine Ergebnis-CSV) | Fit gegen GraphicEQ, Messung rekonstruiert (`approx`), Retarget nur näherungsweise |
| Q30-Überlauf bei Höhen-Boosts (HS > +6 dB @10 kHz) | Pipeline begrenzt, TS-Optimierer muss dieselbe Grenze kennen |
| Optimierer > 300 ms | Gitter 128 Punkte, analytische Ableitungen, Worker; Messung im Test |
| Android: Interface-Claim trennt Lautstärketasten | nur während Sitzung claimen, danach freigeben (wie Contour) |
| Release-Signing | Keystore lokal, nicht eingecheckt; README erklärt Erzeugung |
