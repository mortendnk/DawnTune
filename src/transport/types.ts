/**
 * Platform-neutral HID transport. Desktop = WebHID, Android = Capacitor plugin (Kotlin), development = mock.
 * Payloads are WITHOUT report ID. Every implementation MUST call {@link guardAndPad} before sending.
 */
export interface DeviceInfo {
  vendorId: number;
  productId: number;
  productName: string;
  /** Readable description of the HID collections (for section 0 / debug). */
  collections: string[];
  variant: 'native' | 'walkplay' | 'unknown';
}

export type ReportListener = (reportId: number, data: Uint8Array) => void;

export interface HidTransport {
  readonly kind: 'webhid' | 'mock' | 'android';
  readonly info: DeviceInfo;
  open(): Promise<void>;
  send(reportId: number, payload: Uint8Array): Promise<void>;
  /** Registers a receiver for input reports; returns an unsubscribe function. */
  onReport(cb: ReportListener): () => void;
  close(): Promise<void>;
  /** Called when the device disappears (unplugged). */
  onDisconnect?(cb: () => void): () => void;
}

/**
 * Adapter for the WalkPlay variant (`DAWN PRO 2` with a space, SchemeNo15). Interface only, not implemented
 * (docs/TASK.md section 0). A later adapter would provide its own codec functions and its own allowlist.
 */
export interface ProtocolAdapter {
  readonly id: 'moondrop-native' | 'walkplay-scheme15';
  supports(info: DeviceInfo): boolean;
}
