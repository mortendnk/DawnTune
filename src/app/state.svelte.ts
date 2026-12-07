/**
 * Central app state: current profile (8 bands + preamp + optional measurement/target), undo, debounced auto-send,
 * sync status with the device, recents, settings and custom profiles/targets (IndexedDB).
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
import { i18n, t, type LangSetting } from '../i18n/index.svelte';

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
  /** Fit options for live retarget. */
  opts: FitOptions;
  /** true if the bands come from a retarget/import fit and differ from the DB profile. */
  refit?: boolean;
}

export interface Recent { modelKey: string; display: string; profileId: string }
export interface Settings {
  autoSend: boolean; theme: 'dark' | 'light'; hintDone: boolean; showDebug: boolean;
  /** Level (dB ≤ 0): offset on the profile preamp; the device gets pre-gain = preamp + level. */
  level: number;
  /** true = level takes effect immediately via `01 23` (volatile, T5 2026-11-14); saved 1.5 s after release. */
  levelLive: boolean;
  /** UI language; 'auto' follows the browser. */
  lang: LangSetting;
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

/** Register key for the "displayed = on device" comparison. */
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
  settings = $state<Settings>({ autoSend: true, theme: 'dark', hintDone: false, showDebug: false, level: 0, levelLive: true, lang: 'auto' });
  recents = $state<Recent[]>([]);
  customProfiles = $state<CustomProfile[]>([]);
  customTargets = $state<CustomTarget[]>([]);
  grid = $state<number[]>([]);
  /** Register key of what was last confirmed on the device. */
  private deviceKey = $state<string | null>(null);
  private history: string[] = [];
  private future: string[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private sendQueued = false;
  /** Incremented on every replacement of the current profile; discards stale fits/loads. */
  private fitSeq = 0;
  private selectSeq = 0;
  /** Local changes not yet confirmed on the device (not persisted across app restarts). */
  private unsent = false;

  /** Pre-gain that actually goes to the device: profile preamp + level, on the 0.1 dB grid, −128..0 dB. */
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
    i18n.set(this.settings.lang);
    loadMeta().then((m) => (this.grid = m.grid)).catch((e) => hexlog.warn(`DB-Meta: ${(e as Error).message}`));
    connection.onSnapshot((s, origin) => this.onSnapshot(s, origin));
    $effect.root(() => {
      $effect(() => {
        void this.currentKey;
        this.updateSync();
      });
    });
  }

  // ---- Device ------------------------------------------------------------------------------------------------------

  private onSnapshot(s: Snapshot, origin: 'read' | 'write'): void {
    this.deviceKey = snapshotKey(s);
    if (origin === 'read') {
      const dev = s.raw.map((_, i) => s.bands[i] as Band);
      // The device holds preamp + level; the profile preamp is the remainder.
      const preamp = s.preGainRaw !== null ? Math.max(PREAMP_MIN_UI, Math.min(0, Math.round((s.preGainRaw / 256 - this.settings.level) * 10) / 10)) : this.current.preamp;
      const same = registerKey(this.current.bands, null).split('|')[0] === this.deviceKey.split('|')[0];
      if (same) {
        // Stored profile matches the device → keep it (with name/measurement); preamp/level changed offline is sent afterwards
        if (this.unsent && this.settings.autoSend) this.scheduleSend();
      } else if (this.unsent) {
        // Unsent work (e.g. an import during Android pause, an offline selection) takes precedence over the device state
        if (this.settings.autoSend) this.scheduleSend();
      } else {
        this.pushHistory();
        const neutral = neutralBands();
        this.setCurrent({
          name: t('profile.onDevice'), origin: 'device', preamp, opts: {},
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
    // Displayed = on device: nothing unsent anymore (also after no-op gestures like a click on a band point)
    if (this.sync === 'synced') this.unsent = false;
  }

  /** After a change: send debounced when auto-send is on. */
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

  /** Sends when connected, writable, valid and different. */
  async send(force = false): Promise<void> {
    const session = connection.session;
    if (!session) { this.syncMessage = t('msg.noDevice'); return; }
    if (this.sync === 'sending') { this.sendQueued = true; return; }
    if (connection.snapshot && !connection.snapshot.writable) {
      this.sync = 'blocked';
      this.syncMessage = t('msg.factoryPreset', { index: connection.snapshot.index });
      return;
    }
    if (this.issues.length) { this.syncMessage = this.issues.join('; '); return; }
    if (!force && this.sync === 'synced') return;
    this.sync = 'sending';
    this.syncMessage = null;
    // Remember the key of the state actually sent: changes made during the write stay "unsent".
    const sentKey = this.currentKey;
    try {
      const r = await session.write($state.snapshot(this.current.bands), this.effectivePreamp);
      connection.setSnapshot(r.after, 'write');
      if (r.verified) {
        this.needsPersist = false;
        this.deviceKey = r.after.preGainRaw === null ? `${sentKey.split('|')[0]}|?` : sentKey;
        this.unsent = this.currentKey !== sentKey;
        this.sync = 'synced';
        this.syncMessage = r.after.preGainRaw === null ? t('msg.preGainUnread') : null;
      } else {
        this.sync = 'error';
        this.syncMessage = t('msg.readbackMismatch', { problems: r.problems.join('; ') });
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

  /** Replaces the current profile; running fits and loads of the old profile are discarded. */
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
      this.syncMessage = t('msg.profileLoadFailed', { msg: (e as Error).message });
      return;
    }
    let target: number[] | undefined;
    try { target = (await loadTarget(targetIdFromName(p.target))).fr; } catch { target = undefined; }
    if (seq !== this.selectSeq) return; // another model was selected meanwhile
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

  /** Start of an edit (drag, input): set an undo point. */
  beginEdit(): void { this.pushHistory(); }

  /** Changes a band (clamped to device limits). `commit` = end of the gesture → save/send. */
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

  /** Commits a gesture without further change. */
  commit(): void { this.changed(); }

  // ---- Level -------------------------------------------------------------------------------------------------------

  /**
   * Level control. Live (default): during the gesture only `01 23` (takes effect immediately but is volatile – device test T5),
   * 1.5 s after release the full Hub sequence with save, once, so the level survives unplugging.
   * Without live: only the full sequence after 500 ms of rest. Either way one flash write per gesture.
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
  /** Live level was sent but not saved yet. */
  private needsPersist = false;

  private async sendLevelLive(): Promise<void> {
    const session = connection.session;
    if (!session || !this.settings.autoSend || this.sync === 'blocked') return;
    // During a running write: send afterwards with the full sequence instead of dropping it
    if (this.sync === 'sending') { this.sendQueued = true; return; }
    const want = preGainRaw(this.effectivePreamp);
    if (this.deviceKey?.endsWith(`|${want}`)) return; // already on the device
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

  /** Measurement + target → 8 filters (web worker). */
  async refit(): Promise<void> {
    const c = this.current;
    if (!c.measurement || !c.target || !this.grid.length) return;
    if (c.measurement.length !== this.grid.length || c.target.length !== this.grid.length) {
      this.syncMessage = t('msg.gridMismatch');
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
      this.syncMessage = t('msg.fitFailed', { msg: (e as Error).message });
    } finally {
      if (seq === this.fitSeq) this.fitting = false;
    }
  }

  /** Fits any filter list (e.g. 10 imported ones) as an EQ curve onto 8 filters. */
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
      this.syncMessage = t('msg.fitFailed', { msg: (e as Error).message });
      return 'error';
    } finally {
      if (seq === this.fitSeq) this.fitting = false;
    }
  }

  /** Reset: all 8 bands neutral (PK 0 dB, Q 0.707, device frequencies), preamp and level 0 dB – sent like any change. Undoable. */
  resetFlat(): void {
    this.pushHistory();
    this.selectSeq++;
    this.setCurrent({ name: t('profile.resetName'), origin: 'manual', bands: neutralBands(), preamp: 0, opts: {} });
    this.settings.level = 0;
    void kvSet('settings', $state.snapshot(this.settings));
    this.changed();
  }

  /** Deletes all app data on this device/browser (profiles on the DAC stay untouched). */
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

  // ---- Settings --------------------------------------------------------------------------------------------------

  setSetting<K extends keyof Settings>(k: K, v: Settings[K]): void {
    this.settings[k] = v;
    void kvSet('settings', $state.snapshot(this.settings));
    if (k === 'theme') this.applyTheme();
    if (k === 'lang') i18n.set(this.settings.lang);
  }
  private applyTheme(): void {
    if (typeof document !== 'undefined') document.documentElement.dataset.theme = this.settings.theme;
  }

  /** Backup of all own data as one JSON file. */
  backup(): string {
    return JSON.stringify({
      app: 'DawnTune', v: 1, exported: new Date().toISOString(),
      settings: $state.snapshot(this.settings), recents: $state.snapshot(this.recents),
      customProfiles: $state.snapshot(this.customProfiles), customTargets: $state.snapshot(this.customTargets),
    }, null, 1);
  }
  async restore(text: string): Promise<void> {
    const d = JSON.parse(text) as { app?: string; customProfiles?: CustomProfile[]; customTargets?: CustomTarget[]; settings?: Settings; recents?: Recent[] };
    if (d.app !== 'DawnTune') throw new Error(t('msg.notBackup'));
    if (d.customProfiles) { this.customProfiles = d.customProfiles; await kvSet('customProfiles', d.customProfiles); }
    if (d.customTargets) { this.customTargets = d.customTargets; await kvSet('customTargets', d.customTargets); }
    if (d.recents) { this.recents = d.recents; await kvSet('recents', d.recents); }
    if (d.settings) { this.settings = { ...this.settings, ...d.settings }; await kvSet('settings', this.settings); this.applyTheme(); i18n.set(this.settings.lang); }
  }
}

export const app = new AppState();
