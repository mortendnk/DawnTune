<script lang="ts">
  import { connection } from '../device/connection.svelte';
  import { hexlog, type LogEntry } from '../device/log';
  import type { Band } from '../core/types';
  import { copyText, saveText } from '../app/export';
  import { app } from '../app/state.svelte';
  import { t } from '../i18n/index.svelte';

  let entries = $state<readonly LogEntry[]>([]);
  let filter = $state<'all' | 'io' | 'msg'>('all');
  let autoscroll = $state(true);
  let listEl: HTMLDivElement | undefined = $state();
  let mockResult = $state<string | null>(null);

  $effect(() => hexlog.subscribe((e) => (entries = e)));
  $effect(() => {
    void entries.length;
    if (autoscroll && listEl) queueMicrotask(() => listEl && (listEl.scrollTop = listEl.scrollHeight));
  });

  const shown = $derived(
    entries.filter((e) => filter === 'all' || (filter === 'io' ? e.kind === 'tx' || e.kind === 'rx' : e.kind !== 'tx' && e.kind !== 'rx')),
  );
  const t0 = $derived(entries[0]?.t ?? 0);

  async function copy() {
    try { await copyText(hexlog.exportText()); } catch (e) { hexlog.warn(`Copy: ${(e as Error).message}`); }
  }
  async function download() {
    try {
      await saveText(`dawntune-log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`, hexlog.exportText());
    } catch (e) {
      hexlog.warn(`Export cancelled: ${(e as Error).message}`);
    }
  }

  /** Mock mode only: write a sample profile to see the sequence in the log. */
  async function mockWrite() {
    const s = connection.session;
    if (!s || connection.kind !== 'mock') return;
    const demo: Band[] = [
      { type: 'LS', freq: 105, gain: 4, q: 0.7 },
      { type: 'HS', freq: 10000, gain: -2, q: 0.7 },
      { type: 'PK', freq: 2500, gain: -3, q: 2 },
    ];
    try {
      const r = await s.write(demo, -4);
      mockResult = r.verified ? t('debug.mockVerified') : t('debug.mismatch', { problems: r.problems.join('; ') });
      connection.setSnapshot(r.after, 'write');
    } catch (e) {
      mockResult = (e as Error).message;
    }
  }

  // ---- Diagnostics: does a single pre-gain write take effect without a flash save? (device test T5) ----------------
  let t5Original = $state<number | null>(null);
  let t5Log = $state<string[]>([]);
  let t5Busy = $state(false);
  const fmtDb = (raw: number | null) => (raw === null ? '?' : `${(raw / 256).toFixed(1)} dB`);

  async function t5Send(db: number, label: string) {
    const s = connection.session;
    if (!s) return;
    t5Busy = true;
    try {
      const r = await s.writePreGainOnly(db);
      if (t5Original === null && r.beforeRaw !== null) t5Original = r.beforeRaw;
      const ok = r.afterRaw === r.sentRaw;
      t5Log = [...t5Log, t('debug.t5Line', { label, before: fmtDb(r.beforeRaw), sent: fmtDb(r.sentRaw), read: fmtDb(r.afterRaw), ok: ok ? '✓' : '✗' })];
      await connection.readAll(); // bring the status display up to the new device state
    } catch (e) {
      t5Log = [...t5Log, `${label}: ${(e as Error).message}`];
    } finally {
      t5Busy = false;
    }
  }

  let confirmClear = $state(false);
  async function clearData() {
    confirmClear = false;
    await app.clearAppData();
    location.reload();
  }

  const fmtQ = (b: Band) => b.q.toFixed(3);
</script>

<section class="debug">
  <header>
    <h2>{t('debug.title')}</h2>
    <div class="actions">
      {#if connection.status !== 'nohid'}
        <button onclick={() => connection.pair()}>{t('debug.pair')}</button>
      {/if}
      <button onclick={() => connection.useMock()}>{t('debug.useMock')}</button>
      <button disabled={!connection.session || connection.busy} onclick={() => connection.readAll()}>{t('debug.read')}</button>
      <button disabled={!connection.session} onclick={() => connection.disconnect()}>{t('debug.disconnect')}</button>
      {#if connection.kind === 'mock'}
        <button onclick={mockWrite}>{t('debug.mockWrite')}</button>
      {/if}
    </div>
  </header>

  <div class="status">
    <span class="pill {connection.status}">{connection.status}</span>
    {#if connection.info}
      <span>{connection.info.productName} · {connection.info.vendorId.toString(16).toUpperCase()}:{connection.info.productId.toString(16).toUpperCase().padStart(4, '0')} · {connection.kind ?? '–'}</span>
    {/if}
    {#if connection.firmware}<span>FW {connection.firmware}</span>{/if}
    {#if connection.snapshot}
      <span>{t('debug.eqIndex', { index: connection.snapshot.index })} {connection.snapshot.writable ? t('debug.custom') : t('debug.factory')}</span>
      <span>Global {(connection.snapshot.globalGainRaw / 256).toFixed(1)} dB</span>
      <span>Pre-Gain {connection.snapshot.preGainRaw === null ? '?' : (connection.snapshot.preGainRaw / 256).toFixed(1) + ' dB'}</span>
    {/if}
    {#if connection.error}<span class="err">{connection.error}</span>{/if}
    {#if mockResult}<span>{mockResult}</span>{/if}
  </div>

  {#if connection.session}
    <details class="t5">
      <summary>{t('debug.t5Title')}</summary>
      <ol>
        <li>{t('debug.t5Step1')}</li>
        <li>{t('debug.t5Step2')}</li>
        <li>{t('debug.t5Step3')}</li>
        <li>{t('debug.t5Step4')}</li>
      </ol>
      <p class="muted">{t('debug.t5Note')}</p>
      <div class="actions">
        <button disabled={t5Busy} onclick={() => t5Send(-6, '−6 dB')}>{t('debug.t5Send')}</button>
        <button disabled={t5Busy || t5Original === null} onclick={() => t5Send(t5Original! / 256, t('debug.t5Original'))}>{t('debug.t5Restore', { db: fmtDb(t5Original) })}</button>
      </div>
      {#each t5Log as line, i (i)}<div class="t5line">{line}</div>{/each}
    </details>
  {/if}

  {#if connection.snapshot}
    <table>
      <thead><tr><th>#</th><th>{t('bands.type')}</th><th>Freq</th><th>Gain</th><th>Q</th><th>Q-Reg</th><th>Bank</th></tr></thead>
      <tbody>
        {#each connection.snapshot.bands as b, i (i)}
          <tr>
            <td>{i + 1}</td><td>{b.type}</td><td>{b.freq} Hz</td><td>{b.gain.toFixed(2)} dB</td><td>{fmtQ(b)}</td>
            <td>{connection.snapshot.raw[i]?.q8}</td><td>{connection.snapshot.raw[i]?.bank}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}

  <div class="logbar">
    <label><input type="radio" bind:group={filter} value="all" /> {t('debug.all')}</label>
    <label><input type="radio" bind:group={filter} value="io" /> TX/RX</label>
    <label><input type="radio" bind:group={filter} value="msg" /> {t('debug.messages')}</label>
    <label><input type="checkbox" bind:checked={autoscroll} /> {t('debug.follow')}</label>
    <span class="spacer"></span>
    {#if confirmClear}
      <span class="err">{t('debug.clearConfirm')}</span>
      <button onclick={clearData}>{t('debug.yesDelete')}</button>
      <button onclick={() => (confirmClear = false)}>{t('debug.cancel')}</button>
    {:else}
      <button onclick={() => (confirmClear = true)} title={t('debug.clearDataTitle')}>{t('debug.clearData')}</button>
    {/if}
    <button onclick={copy}>{t('debug.copy')}</button>
    <button onclick={download}>{t('debug.export')}</button>
    <button onclick={() => hexlog.clear()}>{t('debug.clearLog')}</button>
  </div>
  <div class="log" bind:this={listEl}>
    {#each shown as e (e.id)}
      <div class="row {e.kind}">
        <span class="t">{(e.t - t0).toFixed(0)}</span>
        <span class="k">{e.kind.toUpperCase()}</span>
        {#if e.hex}<span class="hex">{e.reportId?.toString(16).padStart(2, '0')} {e.hex}</span>{/if}
        <span class="txt">{e.text}</span>
      </div>
    {/each}
  </div>
</section>

<style>
  .debug { display: flex; flex-direction: column; gap: 10px; }
  header { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
  h2 { font-size: 15px; margin: 0; font-weight: 600; }
  .actions, .logbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .spacer { flex: 1; }
  button {
    background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: 6px;
    padding: 5px 10px; font: inherit; font-size: 13px; cursor: pointer;
  }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button:disabled { opacity: 0.4; cursor: default; }
  .status { display: flex; gap: 12px; flex-wrap: wrap; font-size: 13px; color: var(--muted); align-items: center; }
  .pill { padding: 1px 8px; border-radius: 99px; background: var(--surface); color: var(--fg); }
  .pill.connected { background: color-mix(in srgb, var(--ok) 25%, transparent); }
  .pill.error, .pill.unsupported { background: color-mix(in srgb, var(--err) 25%, transparent); }
  .err { color: var(--err); }
  .t5 { background: var(--surface); border-radius: 8px; padding: 8px 12px; font-size: 13px; }
  .t5 summary { cursor: pointer; font-weight: 600; }
  .t5 ol { margin: 8px 0; padding-left: 20px; }
  .t5 p { margin: 6px 0; }
  .t5line { font-family: ui-monospace, Consolas, monospace; font-size: 12px; margin-top: 4px; }
  table { border-collapse: collapse; font-size: 13px; }
  th, td { padding: 3px 10px; text-align: right; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 500; }
  .log {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 12px; background: var(--surface);
    border-radius: 8px; padding: 8px; height: 360px; overflow: auto;
  }
  .row { display: flex; gap: 10px; white-space: pre; line-height: 1.5; }
  .t { color: var(--muted); min-width: 52px; text-align: right; }
  .k { min-width: 40px; }
  .tx .k { color: var(--accent); }
  .rx .k { color: var(--ok); }
  .warn { color: var(--warn); }
  .error { color: var(--err); }
  .hex { color: var(--fg); opacity: 0.85; }
  .txt { color: var(--muted); }
</style>
