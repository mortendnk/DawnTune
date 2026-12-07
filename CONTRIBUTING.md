# Contributing

Thanks for your interest in DawnTune! Bug reports, new profile sources, translations and code are all welcome.

## Getting started

```bash
npm install
npm run dev        # http://localhost:5173 (Chrome/Edge); use "Mock" if you have no device
```

Before opening a pull request, please run:

```bash
npm run check      # svelte-check + TypeScript (strict)
npm run lint
npm test           # vitest
```

If you touch the Android plugin or the allowlist, also run `npm run android:test` (needs JDK 21 and the Android SDK).

## Ground rules

- **Device safety comes first.** Every frame goes through the allowlist (see [`SECURITY.md`](SECURITY.md)). Don't add
  new write commands without evidence of what they do, and keep the TypeScript and Kotlin allowlists in sync via
  `tests/vectors/allowlist.json`.
- Test against the mock first (`src/transport/mock.ts`). Protocol changes need golden tests (`tests/codec.golden.test.ts`).
- Code, comments and commit messages are in English. User-facing strings go through `t()` with keys in
  `src/i18n/en.ts`; add the German translation in `src/i18n/de.ts` (the compiler enforces completeness).
- Keep it local: no accounts, telemetry or network calls besides loading the app's own files.

## Translations

See "Adding a language" in the [README](README.md#adding-a-language).

## Reporting bugs

Please include:

- the platform (browser and version, or Android version);
- the firmware version shown in the status bar;
- the hex log from the debug panel (⌗ → Copy).
