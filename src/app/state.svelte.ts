/**
 * Zentraler App-Zustand: aktuelles Profil (8 Bänder + Preamp + optional Messung/Target), Undo, Auto-Send mit Debounce,
 * Sync-Status zum Gerät, Recents, Einstellungen und eigene Profile/Targets (IndexedDB).
 */
import { planFor, preGainRaw } from '../core/codec';
import { DAWN_PRO_2 } from '../core/device';
import type { Band } from '../core/types';
import { isShelf } from '../core/types';
import { loadMeta, loadProfile, loadTarget, targetIdFromName, type ModelEntry } from '../db/db';
import { connection } from '../device/connection.svelte';
import { hexlog } from '../device/log';
import { NotWritableError, type Snapshot } from '../device/session';
import { fitCurveAsync, fitProfileAsync } from '../opt/client';
import type { FitOptions } from '../opt/optimizer';
import { kvClear, kvGet, kvSet } from './storage';

export type Origin = 'none' | 'device' | 'db' | 'import' | 'custom' | 'manual';

export interface Current {
  name: string;
  origin: Origin;
  dbId?: string;
  modelKey?: string;
  label?: string;
  bands: Band[];
  preamp: number;
  measurement?: number[];
  approx?: boolean;
  targetId?: string;
  targetName?: string;
  target?: number[];
  /** Fit-Optionen für Live-Retarget. */
  opts: FitOptions;
  /** true, wenn die Bänder aus Retarget/Import-Fit stammen und vom DB-Profil abweichen. */
  refit?: boolean;
}

export interface Recent { modelKey: string; display: string; profileId: string }
export interface Settings {
  autoSend: boolean; theme: 'dark' | 'light'; hintDone: boolean; showDebug: boolean;
  /** Pegel (dB ≤ 0): Offset auf den Profil-Preamp; ans Gerät geht Pre-Gain = Preamp + Pegel. */
  level: number;
  /** true = Pegel wirkt sofort per `01 23` (flüchtig, T5 14.11.2026); gespeichert wird 1,5 s nach dem Loslassen. */
  levelLive: boolean;
}
export interface CustomProfile { id: string; name: string; bands: Band[]; preamp: number; measurement?: number[]; targetName?: string; target?: number[]; opts?: FitOptions }
export interface CustomTarget { id: string; name: string; fr: number[] }

export type SyncState = 'offline' | 'synced' | 'dirty' | 'sending' | 'error' | 'blocked';

const AUTO_SEND_DEBOUNCE = 400;
const PREAMP_MIN_UI = -30;

export function neutralBands(): Band[] {
  return DAWN_PRO_2.defaultFreqs.map((f) => ({ type: 'PK' as const, freq: f, gain: 0, q: DAWN_PRO_2.neutralQ }));
}

function pad8(bands: readonly Band[]): Band[] {
  const n = neutralBands();
  return n.map((def, i) => (bands[i] ? { ...bands[i] } : def));
}

/** Registerschlüssel für den Vergleich „angezeigt = auf Gerät“. */
export function registerKey(bands: readonly Band[], preamp: number | null): string {
  const plan = planFor(bands, null);
  const regs = plan.bands.map((b) => `${b.type}/${b.freq}/${b.q8}/${b.gain8}`).join(',');
  let pre = '?';
  try { if (preamp !== null) pre = String(preGainRaw(preamp)); } catch { pre = 'x'; }
  return `${regs}|${pre}`;
}
function snapshotKey(s: Snapshot): string {
  return `${s.raw.map((r) => `${r.type}/${r.freq}/${r.q8}/${r.gain8}`).join(',')}|${s.preGainRaw ?? '?'}`;
}

class AppState {
  current = $state<Current>({ name: '', origin: 'none', bands: neutralBands(), preamp: 0, opts: {} });
  selected = $state(0);
  sync = $state<SyncState>('offline');
  syncMessage = $state<string | null>(null);
  lastFitMs = $state<number | null>(null);
  fitting = $state(false);
  settings = $state<Settings>({ autoSend: true, theme: 'dark', hintDone: false, showDebug: false, level: 0, levelLive: true });
  recents = $state<Recent[]>([]);
  customProfiles = $state<CustomProfile[]>([]);
  customTargets = $state<CustomTarget[]>([]);
  grid = $state<number[]>([]);
  /** Registerschlüssel dessen, was zuletzt auf dem Gerät bestätigt wurde. */
  private deviceKey = $state<string | null>(null);
  private history: string[] = [];
  private future: string[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private sendQueued = false;
  /** Erhöht bei jedem Austausch des aktuellen Profils; verwirft überholte Fits/Ladevorgänge. */
  private fitSeq = 0;
  private selectSeq = 0;
  /** Lokale Änderungen, die noch nicht bestätigt auf dem Gerät sind (nicht persistiert über App-Neustart). */
  private unsent = false;

  /** Pre-Gain, der tatsächlich ans Gerät geht: Profil-Preamp + Pegel, auf das 0.1-dB-Raster, −128..0 dB. */
  readonly effectivePreamp = $derived(Math.round(Math.max(DAWN_PRO_2.preGainMin, Math.min(0, this.current.preamp + this.settings.level)) * 10) / 10);
  readonly issues = $derived(planFor(this.current.bands, this.effectivePreamp).issues);
  readonly currentKey = $derived(registerKey(this.current.bands, this.effectivePreamp));
  private levelTimer: ReturnType<typeof setTimeout> | null = null;

  async init(): Promise<void> {
    const [settings, recents, profiles, targets, last] = await Promise.all([
      kvGet<Settings>('settings'), kvGet<Recent[]>('recents'), kvGet<CustomProfile[]>('customProfiles'),
      kvGet<CustomTarget[]>('customTargets'), kvGet<Current>('current'),
    ]);
    if (settings) this.settings = { ...this.settings, ...settings };
    if (recents) this.recents = recents;
    if (profiles) this.customProfiles = profiles;
    if (targets) this.customTargets = targets;
    if (last && Array.isArray(last.bands) && last.bands.length === 8) this.current = last;
    this.applyTheme();
    loadMeta().then((m) => (this.grid = m.grid)).catch((e) => hexlog.warn(`DB-Meta: ${(e as Error).message}`));
    connection.onSnapshot((s, origin) => this.onSnapshot(s, origin));
    $effect.root(() => {
      $effect(() => {
        void this.currentKey;
        this.updateSync();
      });
    });
  }

  // ---- Gerät -------------------------------------------------------------------------------------------------------

  private onSnapshot(s: Snapshot, origin: 'read' | 'write'): void {
    this.deviceKey = snapshotKey(s);
    if (origin === 'read') {
      const dev = s.raw.map((_, i) => s.bands[i] as Band);
      // Gerät hält Preamp + Pegel; der Profil-Preamp ist der Rest.
      const preamp = s.preGainRaw !== null ? Math.max(PREAMP_MIN_UI, Math.min(0, Math.round((s.preGainRaw / 256 - this.settings.level) * 10) / 10)) : this.current.preamp;
      const same = registerKey(this.current.bands, null).split('|')[0] === this.deviceKey.split('|')[0];
      if (same) {
        // Gespeichertes Profil passt zum Gerät → behalten (mit Name/Messung); offline geänderter Preamp/Pegel wird nachgesendet
        if (this.unsent && this.settings.autoSend) this.scheduleSend();
      } else if (this.unsent) {
        // Nicht gesendete Arbeit (z. B. Import während Android-Pause, Offline-Auswahl) hat Vorrang vor dem Gerätezustand
        if (this.settings.autoSend) this.scheduleSend();
      } else {
        this.pushHistory();
        const neutral = neutralBands();
        this.setCurrent({
          name: 'Auf dem Gerät', origin: 'device', preamp, opts: {},
          bands: dev.map((b, i) => (b.enabled === false ? (neutral[i] as Band) : { type: b.type, freq: b.freq, gain: b.gain, q: Math.round(b.q * 1000) / 1000 })),
        });
      }
    }
    this.updateSync();
  }

  private updateSync(): void {
    if (!connection.session) { this.sync = 'offline'; return; }
    if (this.sync === 'sending') return;
    if (connection.snapshot && !connection.snapshot.writable) { this.sync = 'blocked'; return; }
    if (!this.deviceKey) { this.sync = 'dirty'; return; }
    const [regs, pre] = this.currentKey.split('|');
    const [dregs, dpre] = this.deviceKey.split('|');
    this.sync = regs === dregs && (dpre === '?' || pre === dpre) && !this.needsPersist ? 'synced' : 'dirty';
    // Angezeigt = auf Gerät: nichts mehr ungesendet (auch nach No-op-Gesten wie einem Klick auf einen Bandpunkt)
    if (this.sync === 'synced') this.unsent = false;
  }

  /** Nach einer Änderung: bei Auto-Send entprellt senden. */
  private changed(): void {
    this.unsent = true;
    void kvSet('current', $state.snapshot(this.current));
    this.updateSync();
    if (this.settings.autoSend) this.scheduleSend();
  }

  scheduleSend(delay = AUTO_SEND_DEBOUNCE): void {
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(() => { this.sendTimer = null; void this.send(); }, delay);
  }

  /** Sendet, wenn verbunden, beschreibbar, gültig und abweichend. */
  async send(force = false): Promise<void> {
    const session = connection.session;
    if (!session) { this.syncMessage = 'Kein Gerät verbunden'; return; }
    if (this.sync === 'sending') { this.sendQueued = true; return; }
    if (connection.snapshot && !connection.snapshot.writable) {
      this.sync = 'blocked';
      this.syncMessage = `Gerät steht auf Werkspreset (EQ-Index ${connection.snapshot.index}) – nichts gesendet`;
      return;
    }
    if (this.issues.length) { this.syncMessage = this.issues.join('; '); return; }
    if (!force && this.sync === 'synced') return;
    this.sync = 'sending';
    this.syncMessage = null;
    // Schlüssel des tatsächlich gesendeten Stands festhalten: Änderungen während des Writes bleiben „ungesendet“.
    const sentKey = this.currentKey;
    try {
      const r = await session.write($state.snapshot(this.current.bands), this.effectivePreamp);
      connection.setSnapshot(r.after, 'write');
      if (r.verified) {
        this.needsPersist = false;
        this.deviceKey = r.after.preGainRaw === null ? `${sentKey.split('|')[0]}|?` : sentKey;
        this.unsent = this.currentKey !== sentKey;
        this.sync = 'synced';
        this.syncMessage = r.after.preGainRaw === null ? 'Bänder bestätigt, Pre-Gain nicht lesbar' : null;
      } else {
        this.sync = 'error';
        this.syncMessage = `Read-back abweichend: ${r.problems.join('; ')}`;
      }
    } catch (e) {
      this.sync = e instanceof NotWritableError ? 'blocked' : 'error';
      this.syncMessage = (e as Error).message;
    }
    if (this.sendQueued) {
      this.sendQueued = false;
      this.sync = 'dirty';
      this.updateSync();
      if (this.sync === 'dirty') void this.send();
    }
  }

  /** Ersetzt das aktuelle Profil; laufende Fits und Ladevorgänge des alten Profils werden dadurch verworfen. */
  private setCurrent(c: Current): void {
    this.fitSeq++;
    this.fitting = false;
    this.current = c;
  }

  // ---- Undo --------------------------------------------------------------------------------------------------------

  private pushHistory(): void {
    this.history.push(JSON.stringify($state.snapshot(this.current)));
    if (this.history.length > 100) this.history.shift();
    this.future = [];
  }
  undo(): void {
    const prev = this.history.pop();
    if (!prev) return;
    this.future.push(JSON.stringify($state.snapshot(this.current)));
    this.setCurrent(JSON.parse(prev) as Current);
    this.changed();
  }
  redo(): void {
    const next = this.future.pop();
    if (!next) return;
    this.history.push(JSON.stringify($state.snapshot(this.current)));
    this.setCurrent(JSON.parse(next) as Current);
    this.changed();
  }

  // ---- Profile -----------------------------------------------------------------------------------------------------

  async selectModel(entry: ModelEntry, profileId?: string): Promise<void> {
    const pid = profileId ?? entry.profiles[0]?.id;
    if (!pid) return;
    const seq = ++this.selectSeq;
    let p;
    try {
      p = await loadProfile(pid);
    } catch (e) {
      this.syncMessage = `Profil nicht ladbar: ${(e as Error).message}`;
      return;
    }
    let target: number[] | undefined;
    try { target = (await loadTarget(targetIdFromName(p.target))).fr; } catch { target = undefined; }
    if (seq !== this.selectSeq) return; // inzwischen anderes Modell gewählt
    this.pushHistory();
    this.setCurrent({
      name: entry.display, origin: 'db', dbId: p.id, modelKey: entry.key, label: p.label,
      bands: pad8(p.filters.map((f) => ({ type: f.type, freq: f.fc, gain: f.gain, q: f.q }))),
      preamp: Math.max(PREAMP_MIN_UI, p.preamp), measurement: p.fr, approx: p.approx,
      targetId: targetIdFromName(p.target), targetName: p.target, target, opts: { bassBoost: p.bassBoost },
    });
    this.selected = 0;
    this.recents = [{ modelKey: entry.key, display: entry.display, profileId: pid }, ...this.recents.filter((r) => r.modelKey !== entry.key)].slice(0, 5);
    void kvSet('recents', $state.snapshot(this.recents));
    this.changed();
  }

  loadCustom(c: CustomProfile): void {
    this.selectSeq++;
    this.pushHistory();
    this.setCurrent({
      name: c.name, origin: 'custom', bands: pad8(c.bands), preamp: c.preamp, measurement: c.measurement,
      targetName: c.targetName, target: c.target, opts: c.opts ?? {},
    });
    this.changed();
  }

  async saveCustom(name: string): Promise<void> {
    const c: CustomProfile = {
      id: crypto.randomUUID(), name, bands: $state.snapshot(this.current.bands), preamp: this.current.preamp,
      measurement: this.current.measurement, targetName: this.current.targetName, target: this.current.target, opts: $state.snapshot(this.current.opts),
    };
    this.customProfiles = [c, ...this.customProfiles];
    this.current.name = name;
    this.current.origin = 'custom';
    await kvSet('customProfiles', $state.snapshot(this.customProfiles));
  }

  async deleteCustom(id: string): Promise<void> {
    this.customProfiles = this.customProfiles.filter((c) => c.id !== id);
    await kvSet('customProfiles', $state.snapshot(this.customProfiles));
  }

  // ---- Bearbeiten --------------------------------------------------------------------------------------------------

  /** Beginn einer Bearbeitung (Drag, Eingabe): Undo-Punkt setzen. */
  beginEdit(): void { this.pushHistory(); }

  /** Ändert ein Band (auf Gerätegrenzen geklemmt). `commit` = Ende der Geste → speichern/senden. */
  setBand(i: number, patch: Partial<Band>, commit = true): void {
    const b = this.current.bands[i];
    if (!b) return;
    const n = { ...b, ...patch };
    const d = DAWN_PRO_2;
    n.freq = Math.round(Math.min(d.maxFreq, Math.max(d.minFreq, n.freq)));
    n.gain = Math.round(Math.min(d.maxGain, Math.max(d.minGain, n.gain)) * 10) / 10;
    const scale = isShelf(n.type) ? d.shelfQScale : 1;
    n.q = Math.round(Math.min(d.maxQ / scale, Math.max(d.minQ / scale, n.q)) * 1000) / 1000;
    this.current.bands[i] = n;
    if (this.current.origin === 'db' || this.current.origin === 'device') this.current.origin = 'manual';
    if (commit) this.changed();
  }

  setPreamp(db: number, commit = true): void {
    this.current.preamp = Math.round(Math.min(0, Math.max(PREAMP_MIN_UI, db)) * 10) / 10;
    if (commit) this.changed();
  }

  /** Commit einer Geste ohne weitere Änderung. */
  commit(): void { this.changed(); }

  // ---- Pegel -------------------------------------------------------------------------------------------------------

  /**
   * Pegelregler. Live (Standard): während der Geste nur `01 23` (wirkt sofort, ist aber flüchtig – Gerätetest T5),
   * 1,5 s nach dem Loslassen einmal die volle Hub-Sequenz mit Save, damit der Pegel ein Abstecken überlebt.
   * Ohne Live: nur die volle Sequenz nach 500 ms Ruhe. In beiden Fällen ein Flash-Write pro Geste.
   */
  setLevel(db: number, commit: boolean): void {
    this.settings.level = Math.round(Math.max(PREAMP_MIN_UI, Math.min(0, db)) * 10) / 10;
    if (this.settings.levelLive) {
      if (this.levelTimer) clearTimeout(this.levelTimer);
      this.levelTimer = setTimeout(() => { this.levelTimer = null; void this.sendLevelLive(); }, 120);
    }
    if (!commit) return;
    void kvSet('settings', $state.snapshot(this.settings));
    this.updateSync();
    if (!this.settings.autoSend) return;
    if (!this.settings.levelLive) { this.scheduleSend(500); return; }
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      if (this.needsPersist) void this.send(true);
    }, 1500);
  }
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** Live-Pegel wurde gesendet, aber noch nicht gespeichert. */
  private needsPersist = false;

  private async sendLevelLive(): Promise<void> {
    const session = connection.session;
    if (!session || !this.settings.autoSend || this.sync === 'blocked') return;
    // Während eines laufenden Writes: danach mit der vollen Sequenz nachsenden statt verwerfen
    if (this.sync === 'sending') { this.sendQueued = true; return; }
    const want = preGainRaw(this.effectivePreamp);
    if (this.deviceKey?.endsWith(`|${want}`)) return; // schon auf dem Gerät
    try {
      const r = await session.writePreGainOnly(this.effectivePreamp);
      this.needsPersist = true;
      if (this.deviceKey && r.afterRaw !== null) this.deviceKey = `${this.deviceKey.split('|')[0]}|${r.afterRaw}`;
      this.updateSync();
    } catch (e) {
      this.syncMessage = (e as Error).message;
    }
  }

  autoPreamp(bandsPreamp: number): void { this.setPreamp(bandsPreamp); }

  // ---- Retarget ----------------------------------------------------------------------------------------------------

  async setTarget(id: string): Promise<void> {
    const custom = this.customTargets.find((t) => t.id === id);
    const t = custom ? { name: custom.name, fr: custom.fr, bassBoost: 0 } : await loadTarget(id);
    this.current.targetId = id;
    this.current.targetName = t.name;
    this.current.target = t.fr;
    this.current.opts = { ...this.current.opts, bassBoost: t.bassBoost };
    await this.refit();
  }

  async setOpts(patch: Partial<FitOptions>): Promise<void> {
    this.current.opts = { ...this.current.opts, ...patch };
    await this.refit();
  }

  /** Messung + Target → 8 Filter (Web Worker). */
  async refit(): Promise<void> {
    const c = this.current;
    if (!c.measurement || !c.target || !this.grid.length) return;
    if (c.measurement.length !== this.grid.length || c.target.length !== this.grid.length) {
      this.syncMessage = 'Messung/Target passen nicht zum Frequenzraster der Profil-DB – bitte Profil neu wählen.';
      return;
    }
    const seq = ++this.fitSeq;
    this.fitting = true;
    try {
      const r = await fitProfileAsync($state.snapshot(this.grid), $state.snapshot(c.measurement), $state.snapshot(c.target), $state.snapshot(c.opts));
      if (seq !== this.fitSeq) return;
      this.pushHistory();
      this.current.bands = pad8(r.bands);
      this.current.preamp = Math.max(PREAMP_MIN_UI, r.preamp);
      this.current.refit = true;
      this.lastFitMs = r.ms;
      this.changed();
    } catch (e) {
      hexlog.error(`Fit: ${(e as Error).message}`);
      this.syncMessage = `Fit fehlgeschlagen: ${(e as Error).message}`;
    } finally {
      if (seq === this.fitSeq) this.fitting = false;
    }
  }

  /** Beliebige Filterliste (z. B. 10 importierte) als EQ-Kurve auf 8 Filter fitten. */
  async refitCurve(eq: number[], name: string): Promise<'ok' | 'nogrid' | 'stale' | 'error'> {
    if (!this.grid.length || eq.length !== this.grid.length) return 'nogrid';
    const seq = ++this.fitSeq;
    this.selectSeq++;
    this.fitting = true;
    try {
      const r = await fitCurveAsync($state.snapshot(this.grid), eq);
      if (seq !== this.fitSeq) return 'stale';
      this.pushHistory();
      this.setCurrent({ name, origin: 'import', bands: pad8(r.bands), preamp: Math.max(PREAMP_MIN_UI, r.preamp), opts: {} });
      this.lastFitMs = r.ms;
      this.changed();
      return 'ok';
    } catch (e) {
      hexlog.error(`Fit: ${(e as Error).message}`);
      this.syncMessage = `Fit fehlgeschlagen: ${(e as Error).message}`;
      return 'error';
    } finally {
      if (seq === this.fitSeq) this.fitting = false;
    }
  }

  /** Reset: alle 8 Bänder neutral (PK 0 dB, Q 0.707, Gerätefrequenzen), Preamp und Pegel 0 dB – wird wie jede Änderung gesendet. Undo möglich. */
  resetFlat(): void {
    this.pushHistory();
    this.selectSeq++;
    this.setCurrent({ name: 'Flach (zurückgesetzt)', origin: 'manual', bands: neutralBands(), preamp: 0, opts: {} });
    this.settings.level = 0;
    void kvSet('settings', $state.snapshot(this.settings));
    this.changed();
  }

  /** Löscht alle App-Daten auf diesem Gerät/Browser (Profile auf dem DAC bleiben unberührt). */
  async clearAppData(): Promise<void> {
    await kvClear();
  }

  applyImportedBands(bands: Band[], preamp: number | null, name: string): void {
    this.pushHistory();
    this.selectSeq++;
    this.setCurrent({ name, origin: 'import', bands: pad8(bands.slice(0, 8)), preamp: Math.max(PREAMP_MIN_UI, Math.min(0, preamp ?? 0)), opts: {} });
    this.changed();
  }

  async addCustomTarget(name: string, fr: number[]): Promise<string> {
    const id = `custom-${crypto.randomUUID().slice(0, 8)}`;
    this.customTargets = [...this.customTargets, { id, name, fr }];
    await kvSet('customTargets', $state.snapshot(this.customTargets));
    return id;
  }

  setMeasurement(name: string, fr: number[]): void {
    this.current.measurement = fr;
    this.current.approx = false;
    if (this.current.origin === 'none' || this.current.origin === 'device') this.current.name = name;
  }

  // ---- Einstellungen -----------------------------------------------------------------------------------------------

  setSetting<K extends keyof Settings>(k: K, v: Settings[K]): void {
    this.settings[k] = v;
    void kvSet('settings', $state.snapshot(this.settings));
    if (k === 'theme') this.applyTheme();
  }
  private applyTheme(): void {
    if (typeof document !== 'undefined') document.documentElement.dataset.theme = this.settings.theme;
  }

  /** Backup aller eigenen Daten als eine JSON-Datei. */
  backup(): string {
    return JSON.stringify({
      app: 'DawnTune', v: 1, exported: new Date().toISOString(),
      settings: $state.snapshot(this.settings), recents: $state.snapshot(this.recents),
      customProfiles: $state.snapshot(this.customProfiles), customTargets: $state.snapshot(this.customTargets),
    }, null, 1);
  }
  async restore(text: string): Promise<void> {
    const d = JSON.parse(text) as { app?: string; customProfiles?: CustomProfile[]; customTargets?: CustomTarget[]; settings?: Settings; recents?: Recent[] };
    if (d.app !== 'DawnTune') throw new Error('Keine DawnTune-Sicherung');
    if (d.customProfiles) { this.customProfiles = d.customProfiles; await kvSet('customProfiles', d.customProfiles); }
    if (d.customTargets) { this.customTargets = d.customTargets; await kvSet('customTargets', d.customTargets); }
    if (d.recents) { this.recents = d.recents; await kvSet('recents', d.recents); }
    if (d.settings) { this.settings = { ...this.settings, ...d.settings }; await kvSet('settings', this.settings); this.applyTheme(); }
  }
}

export const app = new AppState();
