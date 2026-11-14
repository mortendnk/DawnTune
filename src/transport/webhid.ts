/** WebHID-Transport (Chrome/Edge, Secure Context). */
import { DAWN_PRO_2, isDawnPro2 } from '../core/device';
import { guardAndPad } from './guard';
import type { DeviceInfo, HidTransport, ReportListener } from './types';

export function webHidSupported(): boolean {
  return typeof navigator !== 'undefined' && 'hid' in navigator && !!navigator.hid;
}

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

function reportList(reports: readonly HIDReportInfo[] | undefined): string {
  return (reports ?? [])
    .map((r) => {
      const bits = (r.items ?? []).reduce((s, it) => s + (it.reportSize ?? 0) * (it.reportCount ?? 0), 0);
      return `0x${(r.reportId ?? 0).toString(16).padStart(2, '0')}(${bits / 8} B)`;
    })
    .join(', ');
}

/** Beschreibt alle Collections eines HIDDevice (Abschnitt 0: productName, productId, collections). */
export function describeDevice(d: HIDDevice): DeviceInfo {
  const collections = (d.collections ?? []).map((c) =>
    `UsagePage 0x${hex4(c.usagePage ?? 0)} Usage 0x${hex4(c.usage ?? 0)} | In: ${reportList(c.inputReports) || '–'} | Out: ${reportList(c.outputReports) || '–'} | Feature: ${reportList(c.featureReports) || '–'}`,
  );
  const variant = isDawnPro2(d.vendorId, d.productId, d.productName)
    ? 'native'
    : d.vendorId === DAWN_PRO_2.vendorId && /DAWN PRO 2/i.test(d.productName)
      ? 'walkplay'
      : 'unknown';
  return { vendorId: d.vendorId, productId: d.productId, productName: d.productName, collections, variant };
}

/** Hat dieses HIDDevice (bei mehreren Top-Level-Collections liefert Windows mehrere) den Output-Report 0x4B? */
export function hasPeqReport(d: HIDDevice): boolean {
  return (d.collections ?? []).some((c) => (c.outputReports ?? []).some((r) => r.reportId === DAWN_PRO_2.reportId));
}

const FILTERS: HIDDeviceFilter[] = [{ vendorId: DAWN_PRO_2.vendorId }];

/** Bereits freigegebene Moondrop-Geräte (ohne Dialog). */
export async function grantedDevices(): Promise<HIDDevice[]> {
  if (!webHidSupported()) return [];
  const all = await navigator.hid.getDevices();
  return all.filter((d) => d.vendorId === DAWN_PRO_2.vendorId);
}

/** Einmaliger Kopplungsdialog (braucht eine Nutzergeste). */
export async function requestDevices(): Promise<HIDDevice[]> {
  return navigator.hid.requestDevice({ filters: FILTERS });
}

export class WebHidTransport implements HidTransport {
  readonly kind = 'webhid' as const;
  readonly info: DeviceInfo;
  private listeners = new Set<ReportListener>();
  private disconnectListeners = new Set<() => void>();
  private readonly onInput = (e: HIDInputReportEvent) => {
    const data = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
    for (const l of this.listeners) l(e.reportId, data);
  };
  private readonly onDisc = (e: HIDConnectionEvent) => {
    if (e.device === this.device) for (const l of this.disconnectListeners) l();
  };

  constructor(readonly device: HIDDevice) {
    this.info = describeDevice(device);
  }

  async open(): Promise<void> {
    if (this.info.variant !== 'native') throw new Error(`Nicht unterstützte Variante "${this.info.productName}" (${hex4(this.info.productId)})`);
    if (!hasPeqReport(this.device)) throw new Error('Dieses HID-Interface hat keinen Report 0x4B');
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this.onInput);
    navigator.hid.addEventListener('disconnect', this.onDisc);
  }

  async send(reportId: number, payload: Uint8Array): Promise<void> {
    const padded = guardAndPad(reportId, payload);
    await this.device.sendReport(reportId, padded);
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
    this.device.removeEventListener('inputreport', this.onInput);
    navigator.hid.removeEventListener('disconnect', this.onDisc);
    this.listeners.clear();
    if (this.device.opened) await this.device.close();
  }
}
