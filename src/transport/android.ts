/** Android-Transport über das Kotlin-Plugin `UsbHid` (android/app/src/main/java/.../usb/UsbHidPlugin.kt). */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { DAWN_PRO_2, isDawnPro2 } from '../core/device';
import { fromHex, hex } from '../core/num';
import { guardAndPad } from './guard';
import type { DeviceInfo, HidTransport, ReportListener } from './types';

export interface UsbDeviceDesc {
  deviceName: string;
  vendorId: number;
  productId: number;
  productName: string;
  hasPermission: boolean;
  interfaces: string[];
  interface?: number;
  output?: string;
  session?: number;
}

interface UsbHidPlugin {
  list(): Promise<{ devices: UsbDeviceDesc[] }>;
  open(opts: { deviceName?: string }): Promise<UsbDeviceDesc>;
  send(opts: { reportId: number; data: string }): Promise<void>;
  close(opts?: { session?: number }): Promise<void>;
  addListener(event: 'report', cb: (e: { reportId: number; data: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'attached' | 'detached', cb: (e: UsbDeviceDesc) => void): Promise<PluginListenerHandle>;
  addListener(event: 'closed', cb: (e: { reason: string; session?: number }) => void): Promise<PluginListenerHandle>;
}

export const UsbHid = registerPlugin<UsbHidPlugin>('UsbHid');

export function isAndroidNative(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function describeUsb(d: UsbDeviceDesc): DeviceInfo {
  const variant = isDawnPro2(d.vendorId, d.productId, d.productName)
    ? 'native'
    : d.vendorId === DAWN_PRO_2.vendorId && /DAWN PRO 2/i.test(d.productName)
      ? 'walkplay'
      : 'unknown';
  return { vendorId: d.vendorId, productId: d.productId, productName: d.productName, collections: d.interfaces, variant };
}

export class AndroidUsbTransport implements HidTransport {
  readonly kind = 'android' as const;
  info: DeviceInfo;
  private listeners = new Set<ReportListener>();
  private disconnectListeners = new Set<() => void>();
  private handles: PluginListenerHandle[] = [];
  /** Sitzungsnummer des Plugins; `close` schließt nur diese, nie eine inzwischen neu geöffnete. */
  private session: number | undefined;
  /** Nativ bereits geschlossen (Pause/Abziehen) – dann kein eigenes `close` mehr nötig. */
  private nativeClosed = false;

  constructor(private readonly desc: UsbDeviceDesc) {
    this.info = describeUsb(desc);
  }

  async open(): Promise<void> {
    const opened = await UsbHid.open({ deviceName: this.desc.deviceName });
    this.session = opened.session;
    this.info = describeUsb(opened);
    this.info.collections = [...opened.interfaces, `geöffnet: Interface ${opened.interface}, Output über ${opened.output}`];
    if (this.info.variant !== 'native') {
      await UsbHid.close({ session: this.session });
      throw new Error(`Nicht unterstützte Variante "${opened.productName}"`);
    }
    this.handles.push(
      await UsbHid.addListener('report', (e) => {
        const data = fromHex(e.data);
        for (const l of this.listeners) l(e.reportId, data);
      }),
      await UsbHid.addListener('detached', (e) => this.nativeGone(e.session)),
      await UsbHid.addListener('closed', (e) => this.nativeGone(e.session)),
    );
  }

  private nativeGone(session: number | undefined): void {
    if (session !== undefined && session !== this.session) return; // betrifft eine andere Sitzung
    this.nativeClosed = true;
    this.fireDisconnect();
  }

  private fireDisconnect(): void {
    for (const l of this.disconnectListeners) l();
  }

  async send(reportId: number, payload: Uint8Array): Promise<void> {
    const padded = guardAndPad(reportId, payload); // erste Sicherung (TS); das Plugin prüft erneut (Kotlin)
    await UsbHid.send({ reportId, data: hex(padded) });
  }

  onReport(cb: ReportListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onDisconnect(cb: () => void): () => void {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  async close(): Promise<void> {
    for (const h of this.handles) await h.remove();
    this.handles = [];
    this.listeners.clear();
    if (!this.nativeClosed) await UsbHid.close({ session: this.session });
  }
}
