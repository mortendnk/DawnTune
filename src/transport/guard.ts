import { requireSendable } from '../core/allowlist';
import { DAWN_PRO_2 } from '../core/device';

/**
 * Allowlist prüfen (wirft {@link import('../core/allowlist').ForbiddenFrameError}) und auf 63 Byte mit Nullen auffüllen.
 * Jeder Transport ruft das unmittelbar vor `sendReport` auf.
 */
export function guardAndPad(reportId: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  requireSendable(reportId, payload);
  const out = new Uint8Array(DAWN_PRO_2.payloadBytes);
  out.set(payload);
  return out;
}
