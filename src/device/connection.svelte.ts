/**
 * Connection management (Svelte 5 runes): auto-connect via `getDevices()` and `connect` events,
 * one-time pairing, mock mode. Holds transport, session and the last read state.
 */
import { AndroidUsbTransport, describeUsb, isAndroidNative, UsbHid, type UsbDeviceDesc } from '../transport/android';
import { MockTransport } from '../transport/mock';
import type { DeviceInfo, HidTransport } from '../transport/types';
import { describeDevice, grantedDevices, hasPeqReport, requestDevices, WebHidTransport, webHidSupported } from '../transport/webhid';
import { hexlog } from './log';
import { DawnSession, type Snapshot } from './session';
import { t as tr } from '../i18n/index.svelte';

export type ConnStatus = 'idle' | 'nohid' | 'connecting' | 'connected' | 'unsupported' | 'error';

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

function logDevice(info: DeviceInfo): void {
  hexlog.info(`Device: "${info.productName}" VID:PID ${hex4(info.vendorId)}:${hex4(info.productId)} → variant ${info.variant}`);
  info.collections.forEach((c, i) => hexlog.info(`  Collection ${i}: ${c}`));
}

class Connection {
  status = $state<ConnStatus>('idle');
  error = $state<string | null>(null);
  info = $state<DeviceInfo | null>(null);
  firmware = $state<string | null>(null);
  snapshot = $state<Snapshot | null>(null);
  busy = $state(false);
  session: DawnSession | null = null;
  private transport = $state.raw<HidTransport | null>(null);
  private started = false;
  private snapshotListeners = new Set<(s: Snapshot, origin: 'read' | 'write') => void>();

  /** Notified on every new device state (read on connect/"Read" or read-back after a write). */
  onSnapshot(cb: (s: Snapshot, origin: 'read' | 'write') => void): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }
  setSnapshot(s: Snapshot, origin: 'read' | 'write'): void {
    this.snapshot = s;
    for (const l of this.snapshotListeners) l(s, origin);
  }

  get kind(): HidTransport['kind'] | null { return this.transport?.kind ?? null; }
  /** Can the platform talk to a real device (WebHID or Android USB)? */
  readonly canPair = isAndroidNative() || webHidSupported();

  /** On app start: connect permitted devices, listen for plug/unplug. */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (isAndroidNative()) {
      await UsbHid.addListener('attached', (d) => {
        hexlog.info(`USB attached: "${d.productName}"`);
        if (!this.transport && !this.connecting) void this.tryAndroid([d]);
      });
      await UsbHid.addListener('detached', () => { hexlog.warn('Device unplugged'); void this.disconnect(); });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !this.transport && !this.connecting) void this.androidScan();
      });
      await this.androidScan();
      return;
    }
    if (!webHidSupported()) {
      this.status = 'nohid';
      hexlog.warn('No WebHID in this browser (Chrome/Edge required). Mock mode available.');
      return;
    }
    navigator.hid.addEventListener('connect', (e) => {
      hexlog.info(`connect event: "${e.device.productName}"`);
      if (!this.transport && !this.connecting) void this.tryDevices([e.device]);
    });
    navigator.hid.addEventListener('disconnect', (e) => {
      if (this.transport instanceof WebHidTransport && this.transport.device === e.device) {
        hexlog.warn('Device unplugged');
        void this.disconnect();
      }
    });
    await this.tryDevices(await grantedDevices());
  }

  private async androidScan(): Promise<void> {
    try {
      await this.tryAndroid((await UsbHid.list()).devices);
    } catch (e) {
      this.fail(e);
    }
  }

  private async tryAndroid(devices: UsbDeviceDesc[]): Promise<void> {
    if (!devices.length) return;
    devices.forEach((d) => logDevice(describeUsb(d)));
    const d = devices.find((x) => x.productId === 0x011d) ?? devices[0]!;
    if (describeUsb(d).variant === 'walkplay') {
      this.info = describeUsb(d);
      this.status = 'unsupported';
      this.error = tr('msg.walkplay', { name: d.productName });
      return;
    }
    // Without permission Android asks here once (never again after "Always use").
    await this.connect(new AndroidUsbTransport(d));
  }

  /** Einmaliges Koppeln (Nutzergeste). */
  async pair(): Promise<void> {
    if (this.transport || this.connecting) return;
    if (isAndroidNative()) return this.androidScan();
    try {
      const devices = await requestDevices();
      if (!devices.length) return;
      await this.tryDevices(devices);
    } catch (e) {
      this.fail(e);
    }
  }

  async useMock(): Promise<void> {
    await this.disconnect();
    await this.connect(new MockTransport());
  }

  private async tryDevices(devices: HIDDevice[]): Promise<void> {
    if (!devices.length) return;
    devices.forEach((d) => logDevice(describeDevice(d)));
    const candidate = devices.find((d) => describeDevice(d).variant === 'native' && hasPeqReport(d));
    if (!candidate) {
      const walk = devices.find((d) => describeDevice(d).variant === 'walkplay');
      this.info = describeDevice(walk ?? devices[0]!);
      this.status = 'unsupported';
      this.error = walk ? tr('msg.walkplay', { name: walk.productName }) : tr('msg.noDawn');
      hexlog.warn(this.error);
      return;
    }
    await this.connect(new WebHidTransport(candidate));
  }

  /** Is a connection attempt running? Prevents double connections (Android resume: attached + visibilitychange). */
  private connecting: Promise<void> | null = null;

  private connect(t: HidTransport): Promise<void> {
    if (this.connecting) {
      hexlog.info('Connection attempt already running – skipped');
      return this.connecting;
    }
    // Release the lock after 15 s at the latest (e.g. open Android permission dialog, hanging open())
    const timeout = new Promise<void>((resolve) => setTimeout(() => {
      hexlog.warn('Connecting takes too long – a new attempt is possible');
      resolve();
    }, 15000));
    this.connecting = Promise.race([this.doConnect(t), timeout]).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async doConnect(t: HidTransport): Promise<void> {
    if (this.transport && this.transport !== t) await this.disconnect(); // nie zwei Sitzungen gleichzeitig
    this.status = 'connecting';
    this.error = null;
    try {
      await t.open();
      this.transport = t;
      this.info = t.info;
      if (t.kind === 'mock') logDevice(t.info);
      t.onDisconnect?.(() => {
        if (this.transport === t) void this.disconnect();
      });
      this.session = new DawnSession(t);
      this.status = 'connected';
      hexlog.info(`Connected (${t.kind})`);
      await this.readAll();
      if (!this.snapshot) {
        // First read failed: don't stay half-connected
        const msg = this.error;
        await this.disconnect();
        this.status = 'error';
        this.error = msg ?? tr('msg.noResponse');
      }
    } catch (e) {
      await t.close().catch(() => undefined);
      if (this.transport === t) await this.disconnect();
      this.fail(e);
    }
  }

  /** Firmware + kompletter Read. Nur Lesebefehle. */
  async readAll(): Promise<void> {
    const s = this.session;
    if (!s) return;
    this.busy = true;
    try {
      try {
        const fw = await s.readFirmware();
        this.firmware = fw.text || `roh: ${fw.raw.slice(0, 8).join(' ')}`;
      } catch (e) {
        hexlog.warn(`Firmware not readable: ${(e as Error).message}`);
      }
      this.setSnapshot(await s.read(true), 'read');
      this.error = null;
      hexlog.info(`EQ index ${this.snapshot!.index}${this.snapshot!.writable ? ' (custom PEQ)' : ' (factory preset – writing blocked)'}`);
    } catch (e) {
      // Read error on an existing connection: report it but stay connected
      this.error = e instanceof Error ? e.message : String(e);
      hexlog.error(`Read failed: ${this.error}`);
    } finally {
      this.busy = false;
    }
  }

  async disconnect(): Promise<void> {
    this.session?.dispose();
    this.session = null;
    const t = this.transport;
    this.transport = null;
    this.snapshot = null;
    this.firmware = null;
    if (this.status !== 'nohid') this.status = 'idle';
    if (t) await t.close().catch(() => undefined);
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
    this.status = 'error';
    hexlog.error(this.error);
  }
}

export const connection = new Connection();
