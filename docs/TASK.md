# Task: DawnTune, lokaler EQ-Controller für den Moondrop Dawn Pro 2

> **Note (English):** This is the original project specification (in German) that DawnTune was built from.
> It describes the goals, the Dawn Pro 2 protocol as known from Contour/devicePEQ, safety rules and the test plan.
> For usage see the [README](../README.md).

Eigenständig umsetzen. Ziel: alle Funktionen, die MOONDROP Hub (https://hub.moondroplab.tech/) für den Dawn Pro 2 bietet, ohne Account, ohne Cloud, mit minimalem Klickaufwand. Dazu eine eingebaute Profil-Datenbank (AutoEq) und Import eigener Target-Kurven.

Nutzer: Windows 11 mit Chrome/Edge sowie Android-Handy, technisch fit, will so wenig klicken wie möglich. Zwei Ziele aus einer Codebasis: Web-App (Desktop) und Android-App.

---

## 0. Erster Schritt: Gerätevariante prüfen (blockierend)

Es gibt zwei USB-Varianten unter fast gleichem Namen, mit verschiedenen Protokollen:

| USB-Name | VID:PID | Protokoll | Referenz |
|---|---|---|---|
| `DAWN PRO2` (ohne Leerzeichen) | `35D8:011D` | Moondrop-nativ, Report `0x4B` | Contour `MoondropCodec.kt`, devicePEQ `moondropUsbHidHandler.js` |
| `DAWN PRO 2` (mit Leerzeichen) | andere PID | WalkPlay SchemeNo15 | devicePEQ `walkplayHidHandler.js` |

Im Tool: `navigator.hid.requestDevice()` mit Filter auf VID `0x35D8`, dann `productName`, `productId` und alle `collections` loggen. Der Nutzer kann alternativ im Geräte-Manager unter "Hardware-IDs" nachsehen. Implementiere zuerst die native Variante (`35D8:011D`, Firmware 1.5 ist die getestete). Die WalkPlay-Variante nur als Adapter-Interface vorsehen, nicht bauen, solange nicht nötig.

---

## 1. Architekturentscheidung

**Web-App mit WebHID, lokal gehostet, als PWA installierbar.** Kein Electron, kein Treiber.

Begründung: Moondrop Hub selbst ist eine WebHID-App, das Protokoll läuft also im Browser. Chrome/Edge auf Windows können das HID-Interface ohne Treiber öffnen. Nach der ersten Freigabe liefert `navigator.hid.getDevices()` das Gerät ohne Dialog, dadurch Auto-Connect beim Start und bei `connect`-Events.

- Stack: Vite + TypeScript (strict) + Svelte 5. Kurve als SVG oder Canvas. Kein UI-Framework-Ballast.
- Hosting: `npm run dev` lokal reicht, zusätzlich Build für GitHub Pages oder `npx serve dist`. WebHID braucht Secure Context (localhost zählt).
- PWA (Manifest + Service Worker), damit es per Desktop-Icon in einem eigenen Fenster startet.
- Kein Backend. Alles in `IndexedDB` (eigene Profile, letzte Auswahl, Targets).
- Firefox/Safari: kein WebHID, nur Hinweis anzeigen.

### 1a. Android-App (gleiche Codebasis)

Chrome für Android hat aktuell kein WebHID (geplant für Chrome 157, noch nicht ausgeliefert). Deshalb eine native Android-App, aber **ohne zweite Codebasis**:

- **Capacitor** verpackt dieselbe Svelte-App als APK. UI, Codec, Optimierer und Profil-DB bleiben gemeinsam in TypeScript.
- Nur der **Transport** ist plattformspezifisch: ein Interface `HidTransport { open(), send(reportId, payload), onReport(cb), close() }`. Desktop-Implementierung = WebHID, Android-Implementierung = eigenes Capacitor-Plugin in Kotlin.
- Android-Transport nach Contour (`android/app/.../usb/HidTransport.kt`, `HidIo.kt`, Abschnitt "Android" in `PROTOCOL.md`):
  - `UsbManager`, Interface 0 mit `claimInterface(iface, force = true)`
  - Output: `controlTransfer(0x21, 0x09, (0x02 shl 8) or 0x4B, 0, buf64, 64, 1000)` (SET_REPORT, Report-ID als erstes Byte)
  - Input: Interrupt-IN-Endpoint per `UsbRequest`/`requestWait` oder `bulkTransfer`, auf Report-ID `0x4B` filtern
  - Gleiche Allowlist wie Desktop, zusätzlich im Kotlin-Plugin (zweite Sicherung)
- **Wenig Klicks auf Android:** `intent-filter` `USB_DEVICE_ATTACHED` mit `device_filter.xml` für `35D8:011D`. Beim Einstecken öffnet sich die App, Nutzer setzt einmal "Immer für dieses Gerät verwenden", danach kein Berechtigungsdialog mehr. App liest dann sofort und zeigt das aktive Profil.
- Profil-DB als Asset im APK (offline), gleiche JSON-Dateien wie im Web.
- UI mobil: Suche oben, Kurve, darunter Bandliste; Bänder per Touch ziehen, Q per Pinch.
- Build: `npx cap add android`, Gradle-Build per CLI, signierte Release-APK zum Sideloaden (kein Play Store nötig). Min SDK 26.
- Hinweis: Contour (Apache-2.0) ist bereits eine fertige Android-App mit Dawn-Pro-2-Support. Kotlin-Code darf für das Plugin übernommen werden (NOTICE beachten).

---

## 2. Geräteprotokoll Dawn Pro 2 (`35D8:011D`)

Quelle: Contour (Apache-2.0, https://github.com/Chronosauros/contour), insbesondere `research/protocol/PROTOCOL.md`, `devices/moondrop-dawn-pro-2.json`, `android/core/.../native/MoondropCodec.kt`, `MoondropSession.kt`, `core/Dsp.kt`, `core/WalkPlay.kt`. Dort ist die "Write Cfg"-Sequenz von MOONDROP Hub Beta 1.6.5 am echten Gerät mitgeschnitten und akustisch vermessen. Zweitquelle: devicePEQ (0BSD, https://github.com/jeromeof/devicePEQ), `devicePEQ/moondropUsbHidHandler.js`. **Contour ist bei Abweichungen maßgeblich** (neuer, am Gerät verifiziert, z.B. Längenbyte `0x21` statt `0x18` beim Schreiben, Bank-Tag am Ende).

Beide Repos klonen und den Code als Referenz lesen, die Logik in TypeScript portieren. Apache-2.0: NOTICE/Attribution in die App aufnehmen.

### Transport
- HID-Interface 0, Usage Page `0x0C` (Consumer), Report `0x4B` Input/Output, 63 Byte Payload (64 mit ID), Vendor-Page `0xFF01`.
- Report `0x54` existiert: **nie senden**. Report `0x03` (Input, 2 Byte) ignorieren.
- Frame: `OP CMD LEN payload`, `OP` = `0x80` read, `0x01` write. Payload auf 63 Byte mit Nullen auffüllen. Antworten matchen auf `d[0]==0x80 && d[1]==CMD`.
- Werte Q8.8 int16 little-endian. Biquad-Koeffizienten signed Q30 (`* 2^30`), int32 LE, Reihenfolge `b0 b1 b2 -a1 -a2` normiert auf `a0`.
- Pacing: 25 bis 65 ms zwischen Writes wie der Hub (Contour: Band 35 ms, Select 160 ms, Commit 60 ms, Gain 65 ms). Request/Reply mit Timeout 1 s, sauber serialisiert (Command-Queue, nie parallel).

### Befehle
| Zweck | Frame |
|---|---|
| Firmware-Version lesen | `80 0C` |
| aktiven EQ-Index lesen | `80 0F 00` → `d[3]` |
| Band i lesen (0..7) | `80 09 18 00 i 00` → Freq `u16@27`, Q `s16@29 /256`, Gain `s16@31 /256`, Typ `d[33]`, Bank `d[35]`, Koeffizienten ab `d[7]` |
| Global Gain lesen | `80 03` (nur lesen, Gerät ignoriert Writes) |
| Pre-Gain lesen | `80 23 00` |

### Schreibsequenz (exakt wie Hub "Write Cfg")
1. `01 0F 01 07` (Index-Switch, das getestete Gerät ignoriert ihn und bleibt auf Index 9)
2. 8 Bandframes `01 09 21 00 i 00 00 <20 Byte Koeff> f_lo f_hi q_lo q_hi g_lo g_hi TYP 00 BANK 00`
3. `01 0A 04 00 00 FF FF` (Koeffizienten in Register übernehmen)
4. Pre-Gain `01 23 02 lo hi`
5. Global Gain `01 03 02 lo hi` (mit dem zuvor gelesenen Wert, ändert nichts, Hub macht es so)
6. `01 01 00` (in Flash speichern)

Danach alle 8 Bänder zurücklesen und mit dem Gesendeten vergleichen. Nur schreiben, wenn der aktive EQ-Index 7 oder 9 ist (Custom-PEQ-Bank); auf Werkspresets nichts senden und das in der UI anzeigen.

### Filter und Grenzen
- 8 Bänder, immer alle 8 schreiben. Unbenutzte Bänder = PK 0 dB, Q 0.707 auf Default-Frequenzen (Contour `neutralBand`).
- Typen: PK `2`, LS `1`, HS `3`, LP `4`, HP `5`. Bei LP/HP Gain-Feld 0.
- Shelf-Q: Register = Q × √2 (gemessen: das Gerät spielt Register/√2).
- Gain −18..+12 dB (Hub-Default), Q 0.1..10, 20..20000 Hz, Pre-Gain −128..0 dB in 0.1-dB-Schritten (UI: −30..0).
- Biquads nach RBJ Cookbook, Designrate 96 kHz, Shelves in der Slope-Form S = Q (siehe `Dsp.kt`). Werte, die nicht in Q30 passen oder bei Shelves keine reelle Lösung haben, vor dem Senden ablehnen.

### Verboten (nie senden, hart im Code sperren)
- `01 05 01 04` (Flash löschen), `01 FF ...` (Firmware-Upgrade), `01 17 ...` (Flash-Reset), Report `0x54`.
- Die weiteren Befehle aus devicePEQ (DAC-Filter `0x11`, LED `0x18`, Balance `0x16`, DAC-Gain `0x19`, DAC-Mode `0x1D`) gehören zu anderen Moondrop-Geräten. Der Hub bietet sie für den Dawn Pro 2 laut Contour nicht an. Nicht einbauen.

Eine Deny-List-Prüfung vor jedem `sendReport` (Allowlist der erlaubten `OP/CMD`-Paare) ist Pflicht.

---

## 3. Was der Hub für dieses Gerät kann, und was nicht

| Funktion | Status | Umsetzung |
|---|---|---|
| 8-Band PEQ lesen/schreiben, persistent im Flash | belegt | Kernfunktion |
| Pre-Gain | belegt | Regler, automatisch aus Profil-Preamp |
| Global Gain | nur lesen | Anzeige im Infobereich |
| Werkspresets / EQ-Index | lesen ja, Umschalten wird ignoriert | Anzeige, Warnhinweis |
| Hardware-Lautstärke (100 Stufen) | **nicht per HID**, nur Tasten bzw. Windows-Lautstärke | siehe unten |
| Custom-EQ an/aus | **nur per Tastenkombi** (beide Lautstärketasten 2 s, LED orange = an, rot = aus); nach jedem Einstecken laut Moondrop aus | siehe offene Punkte |

**Lautstärke:** Weder Hub noch Contour haben eine Volume-Funktion für den Dawn Pro 2. Eine Webseite kann die Windows-Endpunktlautstärke nicht setzen. Lösung: Ein großer "Pegel"-Regler, der intern den Pre-Gain setzt (digital im 32-Bit-DSP, bei normalen Hörpegeln unkritisch), klar beschriftet. Vorher testen, ob ein einzelner `01 23 02 lo hi` sofort wirkt oder erst nach Commit. Wenn er nur mit Flash-Commit wirkt, Regler entprellen (Schreiben erst nach 500 ms Ruhe), damit der Flash nicht bei jedem Pixel beschrieben wird.

---

## 4. Profil-Datenbank (eingebaut, offline)

Quelle: AutoEq (MIT, https://github.com/jaakkopasanen/AutoEq, letzter Stand Juli 2025, Python-Paket `autoeq` 4.1.x). Umfang: rund 6000 Modelle, rund 8850 Profile über alle Messquellen, davon ca. 3700 In-Ear, 2000 Over-Ear, Rest Earbuds und rig-spezifische Varianten. "Monitore" = In-Ear-Monitore (IEMs); Lautsprecher-Studiomonitore haben in AutoEq keine Profile und sind nicht Teil dieses Tasks.

**Wichtig:** Die fertigen `ParametricEQ.txt` von AutoEq haben **10 Filter** (8 PK + LS + HS). Der Dawn Pro 2 hat **8**. Nicht einfach abschneiden, sondern neu optimieren.

### Build-Pipeline (`tools/build-profiles.py`, einmalig bzw. bei Update)
1. AutoEq-Repo klonen (Sparse-Checkout `measurements/`, `targets/`, `autoeq/`), `pip install autoeq`.
2. Eigene PEQ-Config für 8 Filter: LS 105 Hz Q 0.7 + HS 10 kHz Q 0.7 + 6 PK, Gain-Grenzen ±12 dB, Q 0.1..6 (Basis: `PEQ_CONFIGS['8_PEAKING_WITH_SHELVES']` in `autoeq/constants.py`, Anzahl PK auf 6 reduzieren).
3. Pro Modell eine **empfohlene Quelle** nach fester Priorität: oratory1990 > crinacle (GRAS/711/5128) > Rtings > Innerfidelity > restliche. Alternative Quellen bleiben als auswählbare Varianten erhalten.
4. Pro Quelle das Default-Target wie AutoEq es verwendet (rig-spezifische Harman-Varianten, z.B. `HMS II.3 Harman over-ear 2018 without bass`, für IEM `Harman in-ear 2019` bzw. `AutoEq in-ear`). Mapping aus AutoEq übernehmen, nicht raten.
5. Ausgabe:
   - `public/db/index.json`: kompakt, `[id, hersteller, modell, variante, formfaktor, quelle, rig]`
   - `public/db/p/<id>.json`: 8 Filter + Preamp (vorberechnet) und die Messung, log-resampelt auf ca. 128 Punkte 20 Hz bis 20 kHz (für Live-Retarget)
   - `public/db/targets/*.json`: alle 61 AutoEq-Targets, gleich resampelt
6. Lazy Loading: Index sofort, Profildetails erst bei Auswahl.

### Namensgebung
- Anzeigename: `Hersteller Modell (Variante)`, z.B. `Beyerdynamic DT 700 Pro X`, `Sony WH-1000XM4 (ANC Off)`.
- Quelle und Rig als kleine Chips daneben: `oratory1990 · Over-Ear`, `crinacle · 711`.
- Hersteller normalisieren (Groß/Klein, Aliasse wie "Sennheiser"/"SENNHEISER"), Duplikate pro Modell zusammenführen, Varianten in Klammern behalten.
- Suche: Fuzzy über Hersteller + Modell, Tippfehler-tolerant, Ergebnis nach Formfaktor gruppiert.

### Beispiel DT 700 Pro X
AutoEq hat drei Quellen: oratory1990, Rtings (HMS II.3), Kuulokenurkka. Die drei weichen im Hochton deutlich ab (oratory1990 −2.0 dB bei 5.7 kHz, Rtings −8.5 dB bei 7.8 kHz). Default: oratory1990. Alle drei als Varianten anbieten. Das Profil auf der Moondrop-Seite ist ohne Account nicht prüfbar und unbekannter Herkunft; nicht nachbauen.

---

## 5. Target-Kurven und Live-Optimierung

- Import: CSV/TXT `frequency,raw` (AutoEq-Format), squig.link-Exporte, REW-Textexport. Tolerant parsen (Komma/Semikolon/Tab, Kommentarzeilen, dB-Offset normieren auf 1 kHz = 0).
- Import von fertigen PEQ-Dateien: AutoEq `ParametricEQ.txt`, Equalizer APO `config.txt`, Wavelet/Poweramp-JSON soweit trivial. Mehr als 8 Filter: Warnung und "auf 8 neu fitten" anbieten (Antwort der importierten Filter berechnen, dann gegen diese Kurve optimieren).
- Live-Retarget im Browser: Messung + gewähltes Target → 8-Filter-Fit. Eigenen Optimierer in TS schreiben (Startwerte wie AutoEq, dann Levenberg-Marquardt oder Nelder-Mead auf Fehler im log-Frequenzraum, Gewichtung 20 Hz bis 10 kHz stärker, Treble-Glättung wie AutoEq). In einem Web Worker, Ziel < 300 ms pro Fit.
- Optionale Regler wie AutoEq: Bass-Boost (Low-Shelf auf Target), Tilt, Treble-Begrenzung, Preamp automatisch = −max(Positivgain der Summenkurve).
- Nutzerdefinierte Targets und Profile in IndexedDB, Export/Import als eine JSON-Datei (Backup).

---

## 6. UX: so wenig Klicks wie möglich

- Start: App öffnet, verbindet automatisch (`getDevices()` + `navigator.hid.onconnect`), liest Bänder, zeigt Kurve. Nur beim allerersten Mal ein Klick "Gerät koppeln".
- Hauptaktion: Suchfeld fokussiert beim Start. Tippen, Enter = Profil gewählt, **automatisch gesendet** (mit 400 ms Debounce) und zurückgelesen. Kein extra "Anwenden" nötig, Option "Auto-Send" standardmäßig an.
- Zuletzt verwendete Profile (5) als Ein-Klick-Chips.
- Tastatur: `/` Suche, `1..8` Band wählen, Pfeiltasten Freq/Gain, `Shift` für grob, `Ctrl+Z` Undo, `Ctrl+S` senden.
- Bänder direkt in der Kurve ziehen (Punkt = Freq/Gain, Mausrad = Q).
- Statuszeile: verbunden / Firmware / aktiver EQ-Index / "auf Gerät = angezeigt" (grün nach erfolgreichem Read-back, gelb bei ungesendeten Änderungen).
- Deutlicher, einmaliger Hinweis: "Custom EQ am Gerät aktivieren: beide Lautstärketasten 2 s halten, LED orange." Nur zeigen, wenn nicht als erledigt markiert.
- A/B: Taste hält "Flat" (schreibt temporär flache Bänder und danach zurück) nur wenn Schreiben schnell und flash-schonend möglich ist, sonst weglassen.

## 7. Design

Simpel und hochwertig, dunkel als Default, hell optional.
- Ein einziger Screen: oben Statuszeile, Mitte großer Frequenzgang (Messung grau, Target gestrichelt, Ergebnis kräftige Akzentfarbe, EQ-Kurve dünn), rechts bzw. unten Profilsuche und Bandtabelle.
- Typografie: eine Variable-Sans (z.B. Inter oder Geist), Zahlen tabellarisch.
- Eine Akzentfarbe, keine Verläufe, wenig Rahmen, viel Luft, weiche Mikroanimationen beim Kurvenwechsel.
- Log-Frequenzachse mit Rastern bei 20/50/100/200/500/1k/2k/5k/10k/20k, dB-Achse ±15.
- Responsiv, aber Desktop zuerst.

---

## 8. Offene Punkte, die du am Gerät klären musst

1. **Variante** (Abschnitt 0).
2. **Custom-EQ-Schalter per HID:** Ob Register `0x0F` oder ein anderer Befehl den Zustand "Custom EQ an" trägt, ist unbekannt. Vorgehen: nur lesen. `80 0F 00` mit EQ an und aus (per Tastenkombi umschalten) vergleichen, ebenso alle Reads aus Abschnitt 2. Nichts Neues schreiben, solange es nicht eindeutig ist. Falls ein Read den Zustand zeigt: in der UI anzeigen. Ein Write-Experiment nur nach Rückfrage beim Nutzer.
3. **Pre-Gain live:** wirkt `01 23` ohne `01 01 00`? Entscheidet über den Pegelregler.
4. **Flash-Schonung:** wie oft speichert das Gerät? Auto-Send entprellen, Commit nur bei Änderung.
5. **Bank 7 vs. 9:** Contour beobachtet, dass das Gerät auf Index 9 bleibt und dort schreibt. Aktuellen Index lesen und Bank-Tag entsprechend setzen; Read-back prüfen.

## 9. Akzeptanzkriterien

- Kaltstart bis "Profil aktiv auf Gerät": App öffnen, 2 bis 4 Buchstaben tippen, Enter. Kein weiterer Klick.
- Read-back nach jedem Write identisch (Q8.8-Toleranz).
- Vor jedem `sendReport` greift die Allowlist; Unit-Test, der verbotene Frames ablehnt.
- Golden-Tests: Frames für ein festes Profil byte-genau gegen Contours Codec (Testvektoren aus `android/core/src/test/.../MoondropShelfQTest.kt` und weiteren Moondrop-Tests übernehmen).
- Profil-DB vollständig (alle AutoEq-Modelle), Suche "dt 700" findet DT 700 Pro X mit drei Varianten.
- Target-Import einer CSV erzeugt innerhalb von 1 s einen 8-Band-Fit.
- Mock-Device-Modus (ohne Hardware entwickelbar), Debug-Panel mit TX/RX-Hexlog.
- Android: Dongle einstecken öffnet die App ohne Dialog (nach einmaliger Freigabe), gleiche Frames byte-genau wie Desktop (gemeinsame Golden-Tests), Release-APK baut per `./gradlew assembleRelease`.

## 10. Referenzen

- Contour (Apache-2.0): https://github.com/Chronosauros/contour (Protokoll, Hub-Mitschnitt, Codec, Tests)
- devicePEQ (0BSD): https://github.com/jeromeof/devicePEQ (`moondropUsbHidHandler.js`, `usbHidConnector.js`, `usbDeviceConfig.js`)
- Audiocular-Aura (GPL-3.0, nur lesen, nichts kopieren): https://github.com/henryshuen/Audiocular-Aura
- AutoEq (MIT): https://github.com/jaakkopasanen/AutoEq, `autoeq/constants.py` für PEQ-Configs
- WebHID: https://developer.chrome.com/docs/capabilities/hid
