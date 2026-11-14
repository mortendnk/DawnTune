/**
 * Verbindungsverwaltung (Svelte-5-Runes): Auto-Connect über `getDevices()` und `connect`-Events,
 * einmaliges Koppeln, Mock-Modus. Hält Transport, Session und den zuletzt gelesenen Zustand.
 */
import { AndroidUsbTransport, describeUsb, isAndroidNative, UsbHid, type UsbDeviceDesc } from '../transport/android';
import { MockTransport } from '../transport/mock';
import type { DeviceInfo, HidTransport } from '../transport/types';
import { describeDevice, grantedDevices, hasPeqReport, requestDevices, WebHidTransport, webHidSupported } from '../transport/webhid';
import { hexlog } from './log';
import { DawnSession, type Snapshot } from './session';

export type ConnStatus = 'idle' | 'nohid' | 'connecting' | 'connected' | 'unsupported' | 'error';

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

function logDevice(info: DeviceInfo): void {
  hexlog.info(`Gerät: "${info.productName}" VID:PID ${hex4(info.vendorId)}:${hex4(info.productId)} → Variante ${info.variant}`);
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

  /** Benachrichtigt bei jedem neuen Gerätezustand (Read beim Verbinden/„Lesen“ oder Read-back nach einem Write). */
  onSnapshot(cb: (s: Snapshot, origin: 'read' | 'write') => void): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }
  setSnapshot(s: Snapshot, origin: 'read' | 'write'): void {
    this.snapshot = s;
    for (const l of this.snapshotListeners) l(s, origin);
  }

  get kind(): HidTransport['kind'] | null { return this.transport?.kind ?? null; }
  /** Kann die Plattform ein echtes Gerät ansprechen (WebHID oder Android-USB)? */
  readonly canPair = isAndroidNative() || webHidSupported();

  /** Beim App-Start: freigegebene Geräte verbinden, auf An-/Abstecken hören. */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (isAndroidNative()) {
      await UsbHid.addListener('attached', (d) => {
        hexlog.info(`USB angesteckt: "${d.productName}"`);
        if (!this.transport && !this.connecting) void this.tryAndroid([d]);
      });
      await UsbHid.addListener('detached', () => { hexlog.warn('Gerät abgezogen'); void this.disconnect(); });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !this.transport && !this.connecting) void this.androidScan();
      });
      await this.androidScan();
      return;
    }
    if (!webHidSupported()) {
      this.status = 'nohid';
      hexlog.warn('Kein WebHID in diesem Browser (Chrome/Edge nötig). Mock-Modus verfügbar.');
      return;
    }
    navigator.hid.addEventListener('connect', (e) => {
      hexlog.info(`connect-Event: "${e.device.productName}"`);
      if (!this.transport && !this.connecting) void this.tryDevices([e.device]);
    });
    navigator.hid.addEventListener('disconnect', (e) => {
      if (this.transport instanceof WebHidTransport && this.transport.device === e.device) {
        hexlog.warn('Gerät abgezogen');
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
      this.error = `"${d.productName}" ist die WalkPlay-Variante (anderes Protokoll) und wird noch nicht unterstützt.`;
      return;
    }
    // Ohne Berechtigung fragt Android hier einmal (nach „Immer verwenden“ nie wieder).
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
      this.error = walk
        ? `"${walk.productName}" ist die WalkPlay-Variante (anderes Protokoll) und wird noch nicht unterstützt.`
        : 'Kein Dawn Pro 2 (35D8:011D, "DAWN PRO2") mit Report 0x4B gefunden.';
      hexlog.warn(this.error);
      return;
    }
    await this.connect(new WebHidTransport(candidate));
  }

  /** Läuft gerade ein Verbindungsaufbau? Verhindert doppelte Verbindungen (Android-Resume: attached + visibilitychange). */
  private connecting: Promise<void> | null = null;

  private connect(t: HidTransport): Promise<void> {
    if (this.connecting) {
      hexlog.info('Verbindungsaufbau läuft bereits – übersprungen');
      return this.connecting;
    }
    // Sperre spätestens nach 15 s lösen (z. B. offener Android-Berechtigungsdialog, hängendes open())
    const timeout = new Promise<void>((resolve) => setTimeout(() => {
      hexlog.warn('Verbindungsaufbau dauert zu lange – erneuter Versuch möglich');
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
      hexlog.info(`Verbunden (${t.kind})`);
      await this.readAll();
      if (!this.snapshot) {
        // Erster Read fehlgeschlagen: nicht halb verbunden bleiben
        const msg = this.error;
        await this.disconnect();
        this.status = 'error';
        this.error = msg ?? 'Gerät antwortet nicht';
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
        hexlog.warn(`Firmware nicht lesbar: ${(e as Error).message}`);
      }
      this.setSnapshot(await s.read(true), 'read');
      this.error = null;
      hexlog.info(`EQ-Index ${this.snapshot!.index}${this.snapshot!.writable ? ' (Custom-PEQ)' : ' (Werkspreset – Schreiben gesperrt)'}`);
    } catch (e) {
      // Lesefehler bei bestehender Verbindung: melden, aber verbunden bleiben
      this.error = e instanceof Error ? e.message : String(e);
      hexlog.error(`Lesen fehlgeschlagen: ${this.error}`);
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
