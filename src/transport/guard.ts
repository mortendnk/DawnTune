import { requireSendable } from '../core/allowlist';
import { DAWN_PRO_2 } from '../core/device';

/**
 * Check the allowlist (throws {@link import('../core/allowlist').ForbiddenFrameError}) and pad with zeros to 63 bytes.
 * Every transport calls this immediately before `sendReport`.
 */
export function guardAndPad(reportId: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  requireSendable(reportId, payload);
  const out = new Uint8Array(DAWN_PRO_2.payloadBytes);
  out.set(payload);
  return out;
}
