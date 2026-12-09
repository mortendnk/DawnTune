# DawnTune

**English** · [Deutsch](README.de.md)

Local EQ controller for the **Moondrop Dawn Pro 2** USB DAC/amp (USB `35D8:011D`, product name `DAWN PRO2`): read and write the 8-band PEQ and pre-gain, a built-in headphone profile database (every AutoEq model, re-optimized for the device's 8 filters), and custom target curves with live retargeting. No account, no cloud, no backend: everything runs on your machine.

One codebase (TypeScript, Svelte 5) for two targets:

- **Desktop:** web app using WebHID in Chrome or Edge, installable as a PWA
- **Android:** Capacitor app with its own Kotlin USB plugin

The UI is available in English and German. It follows the browser language, and you can switch it with the **EN/DE** button at the top right.

> The `DAWN PRO 2` variant (with a space, WalkPlay protocol) is detected but not supported.
>
> DawnTune is an unofficial project and is not affiliated with Moondrop. Use it at your own risk; see [Safety](#safety).

---

## Desktop (Windows/macOS/Linux, Chrome or Edge)

Requirement: Node.js 22 or newer.

```bash
npm install
```

```bash
npm run dev
```

Then open <http://localhost:5173> in **Chrome or Edge**. WebHID needs a secure context, and `localhost` counts as one.

1. Plug in the Dawn Pro 2, click **"Pair device"** once and pick the Moondrop entry in the dialog. After that the app connects automatically on every start.
2. **Enable custom EQ on the device:** hold both volume buttons for 2 s until the LED turns orange. According to Moondrop it resets after every replug.
3. Type a headphone name (e.g. `dt 700`) and press **Enter**. The profile is sent after 400 ms and read back. A green dot at the top means "on device = displayed".

No device at hand? **"Mock"** starts a simulated device.

**Level:** the large slider lowers the level digitally via the device's pre-gain. While you drag it, the change takes effect immediately. 1.5 s after you release it, the level is saved once so it survives unplugging.

**Reset:** "Reset" in the profile panel sets all bands, the preamp and the level to 0 dB and writes that to the device (undo with Ctrl+Z). "Clear app data" in the debug panel (⌗) removes custom profiles, targets, history and settings.

**Custom EQ state:** the app cannot read whether custom EQ is active (LED orange), and the device turns it off after every replug. The status bar reminds you of this ("LED orange?").

### Self-hosting on a home server (Proxmox LXC)

In the Proxmox shell (web UI → node → **Shell**), the first time:

```bash
CREATE=1 bash -c "$(curl -fsSL https://raw.githubusercontent.com/mortendnk/DawnTune/main/deploy/lxc/pve-deploy.sh)"
```

To update, run the same line without `CREATE=1`. It downloads the latest release, checks its checksum and updates the
existing container, keeping its mode (HTTPS or HTTP behind a reverse proxy). Without `CREATE=1` it never creates a
container. From a PC with the source code, `npm run deploy:pve -- <proxmox-host-ip>` does the same with a local build.

To only build the package:

```bash
npm run package:web
```

This produces `release/dawntune-web-<version>.tar.gz` with the built app and `install.sh`. The script sets up Caddy with **HTTPS** (internal CA) in a Debian/Ubuntu container, because WebHID only works over HTTPS. The step-by-step guide covers the container, installation, importing the CA on Windows, and running behind an existing reverse proxy: [`deploy/lxc/README.md`](deploy/lxc/README.md).

### Install as an app (PWA)

```bash
npm run build
```

```bash
npx serve dist
```

Open the printed `localhost` address in Chrome/Edge and install it via the install icon in the address bar. DawnTune then runs in its own window and works offline.

### Controls

| Key | Action |
|---|---|
| `/` | Search |
| `Enter` | Select and send profile |
| `1`–`8` | Select band |
| `←` `→` | Frequency (`Shift` = coarse) |
| `↑` `↓` | Gain ±0.1 dB (`Shift` = ±1 dB) |
| `[` `]` / mouse wheel on a band point | Q |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+S` | Send |

You can drag band points in the curve (frequency/gain); on touch screens a two-finger pinch changes Q.

**Import** reads:

- AutoEq CSV, squig.link and REW exports (as a target or as a measurement);
- GraphicEQ files;
- PEQ files: AutoEq `ParametricEQ.txt`, Equalizer APO and JSON.

More than 8 filters are refitted to 8. **Backup** saves custom profiles and targets as one JSON file. The debug panel (⌗) shows every frame sent and received as a hex log.

---

## Android

### Installing the APK

1. Copy the APK to your phone, or run `adb install DawnTune-release.apk`.
2. Allow installing from unknown sources for your file manager or browser, then open the APK.
3. Plug in the Dawn Pro 2. Android asks whether to open DawnTune: tick **"Always use for this device"** and confirm. From then on, plugging in the dongle opens the app without a dialog, and it reads the active profile right away.

While the app is in the foreground it claims the HID interface, so the dongle's volume buttons don't work. In the background the app releases the interface.

### Building the APK yourself

Requirements:

- JDK 21;
- Android SDK with `platforms/android-36`, `build-tools/35.0.0` and `platform-tools`;
- `android/local.properties` containing `sdk.dir=…`.

Create a signing key once. Choose your own password and keep it safe: later versions can only be installed over the old one if they are signed with the same key.

```bash
keytool -genkeypair -v -keystore android/dawntune-release.jks -alias dawntune -keyalg RSA -keysize 4096 -validity 10000
```

Then create `android/keystore.properties`. **Never commit it.** It is in `.gitignore`, along with `*.jks` and `*.keystore`.

```properties
storeFile=dawntune-release.jks
storePassword=YOUR_PASSWORD
keyAlias=dawntune
keyPassword=YOUR_PASSWORD
```

Build:

```bash
npm run android:release
```

The result is `android/app/build/outputs/apk/release/app-release.apk`. Without `keystore.properties` you get an unsigned APK that cannot be installed; for testing, `cd android && gradlew assembleDebug` is enough.

To test the device directly from your PC (dongle plugged into the PC), run the command below. It writes test profiles and then restores the original state byte for byte.

```bash
npx tsx tools/device-cli.ts selftest
```

Kotlin unit tests (they share test vectors with the web app):

```bash
npm run android:test
```

---

## Development

```bash
npm test
```

```bash
npm run check
```

```bash
npm run lint
```

| Folder | Contents |
|---|---|
| `src/core` | Protocol codec, allowlist, biquad math |
| `src/transport` | `HidTransport` interface; WebHID, Android, mock |
| `src/device` | Session (queue, request/reply, write with read-back), connection, hex log |
| `src/opt` | 8-filter optimizer (web worker) |
| `src/db`, `public/db` | Profile DB: loading, search, generated data |
| `src/io` | Import of curves and PEQ files |
| `src/ui`, `src/app` | UI and app state |
| `src/i18n` | Translations (`en.ts` is the reference, `de.ts`) |
| `android/` | Capacitor project, `usb/UsbHidPlugin.kt`, `usb/DawnAllowlist.kt` |
| `tools/build-profiles.py` | Profile pipeline |
| `tools/device-cli.ts` | Test the device directly from a PC (node-hid, same session and allowlist): `info`, `read`, `backup`, `restore`, `write-test`, `pregain`, `monitor` |
| `deploy/lxc` | Self-hosting scripts (Caddy in an LXC container) |
| `research/device-runs` | Logs and backup from the device tests |
| `tests/vectors` | Test vectors (Hub capture, read log, allowlist) shared by TS and Kotlin |
| `docs/` | Original specification and development log (German) |

### Adding a language

1. Copy `src/i18n/de.ts` to e.g. `fr.ts`. It is typed as `Record<MessageKey, string>`, so the compiler reports missing keys.
2. Translate the strings. `{name}`-style placeholders must stay as they are.
3. Register the language in `src/i18n/index.svelte.ts` (`Lang`, `LANGS`, `DICTS`).

### Regenerating the profile DB

You need:

- AutoEq as a reference checkout in `ref/AutoEq`: a sparse checkout of `measurements targets autoeq dbtools`, plus `results/crinacle/**/*GraphicEQ.txt`;
- a Python environment with numpy, scipy, matplotlib, pillow, tabulate, pyyaml and tqdm.

```bash
python -m venv tools/.venv
```

```bash
tools/.venv/Scripts/python -m pip install numpy scipy matplotlib pillow tabulate pyyaml tqdm
```

```bash
tools/.venv/Scripts/python tools/build-profiles.py
```

This takes about 2 minutes. Details and deviations from AutoEq are in [`docs/PLAN.md`](docs/PLAN.md).

---

## Safety

The app talks to real hardware, so every frame is guarded. See also [`SECURITY.md`](SECURITY.md).

- Every frame passes an **allowlist** before it is sent (`src/core/allowlist.ts`; on Android also `DawnAllowlist.kt`). Flash erase (`01 05`), firmware (`01 FF`), flash reset (`01 17`), offset save (`01 04`) and report `0x54` are blocked by name.
- Writes only go to EQ index 7 or 9 (custom PEQ). On a factory preset the app sends nothing.
- After every write all 8 bands are read back and compared byte for byte.

## Contributing

Issues and pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License and sources

Apache-2.0, see `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`. The protocol and test vectors are based on these projects:

- [Contour](https://github.com/Chronosauros/contour) (Apache-2.0);
- [devicePEQ](https://github.com/jeromeof/devicePEQ) (0BSD).

The profile database comes from [AutoEq](https://github.com/jaakkopasanen/AutoEq) (MIT). Moondrop and Dawn Pro 2 are trademarks of their respective owners; DawnTune is unofficial.
