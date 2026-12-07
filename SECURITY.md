# Security policy

## Device safety

DawnTune writes to the flash memory of a USB device. The most important property of the code is therefore that
**it never sends a frame outside a fixed allowlist**:

- `src/core/allowlist.ts` (web) and `android/.../usb/DawnAllowlist.kt` (Android) are the only gates to the device.
  Both are tested against the same vectors in `tests/vectors/allowlist.json`.
- Flash erase (`01 05`), firmware/DFU (`01 FF`), flash reset (`01 17`), offset save (`01 04`) and HID report `0x54`
  are blocked explicitly.
- Writes only happen on a custom EQ slot (index 7 or 9), and every write is verified by reading all bands back.

Changes that add new write commands or relax the allowlist need a clear justification (a protocol capture or a
reference implementation) and tests. They will be reviewed with particular care.

## Reporting a vulnerability

If you find a way to make DawnTune send a frame outside the allowlist, or any other security issue (for example in the
self-hosting scripts under `deploy/`), please **do not open a public issue**. Report it privately via
[GitHub Security Advisories](https://github.com/mortendnk/DawnTune/security/advisories/new) instead.

Please include the steps to reproduce and, if possible, the hex log from the debug panel.

## Secrets

The repository contains no secrets. The Android signing key (`*.jks`, `keystore.properties`) and
`android/local.properties` are local-only and listed in `.gitignore`. Never commit them.
