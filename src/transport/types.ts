/**
 * Plattformneutraler HID-Transport. Desktop = WebHID, Android = Capacitor-Plugin (Kotlin), Entwicklung = Mock.
 * Payloads sind OHNE Report-ID. Jede Implementierung MUSS vor dem Senden {@link guardAndPad} aufrufen.
 */
export interface DeviceInfo {
  vendorId: number;
  productId: number;
  productName: string;
  /** Lesbare Beschreibung der HID-Collections (für Abschnitt 0 / Debug). */
  collections: string[];
  variant: 'native' | 'walkplay' | 'unknown';
}

export type ReportListener = (reportId: number, data: Uint8Array) => void;

export interface HidTransport {
  readonly kind: 'webhid' | 'mock' | 'android';
  readonly info: DeviceInfo;
  open(): Promise<void>;
  send(reportId: number, payload: Uint8Array): Promise<void>;
  /** Registriert einen Empfänger für Input-Reports; gibt eine Abmeldefunktion zurück. */
  onReport(cb: ReportListener): () => void;
  close(): Promise<void>;
  /** Wird aufgerufen, wenn das Gerät verschwindet (Abziehen). */
  onDisconnect?(cb: () => void): () => void;
}

/**
 * Adapter für die WalkPlay-Variante (`DAWN PRO 2` mit Leerzeichen, SchemeNo15). Nur Schnittstelle, nicht implementiert
 * (TASK.md Abschnitt 0). Ein späterer Adapter liefert eigene Codec-Funktionen und eine eigene Allowlist.
 */
export interface ProtocolAdapter {
  readonly id: 'moondrop-native' | 'walkplay-scheme15';
  supports(info: DeviceInfo): boolean;
}
