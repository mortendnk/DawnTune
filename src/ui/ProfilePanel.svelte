<script lang="ts">
  /** Aktuelles Profil: Quelle/Varianten, Target + Live-Retarget-Regler, Import, eigene Profile, Backup. */
  import { app } from '../app/state.svelte';
  import { FreqGrid, responseDb } from '../core/dsp';
  import { loadIndex, loadTargetList, type ModelEntry } from '../db/db';
  import { FORM_LABEL } from '../db/search';
  import { importText, toEapo, type ImportResult } from '../io/import';
  import { copyText, saveText } from '../app/export';

  let targets = $state<{ id: string; name: string }[]>([]);
  let models = $state<ModelEntry[]>([]);
  let pending = $state<{ name: string; result: ImportResult } | null>(null);
  let note = $state<string | null>(null);
  let fileInput: HTMLInputElement | undefined = $state();
  let backupInput: HTMLInputElement | undefined = $state();

  $effect(() => {
    loadTargetList().then((t) => (targets = t)).catch(() => {});
    loadIndex().then((m) => (models = m)).catch(() => {});
  });

  const model = $derived(app.current.modelKey ? models.find((m) => m.key === app.current.modelKey) : undefined);
  const hasMeas = $derived(!!app.current.measurement);

  async function onFile(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!f) return;
    note = null;
    if (!app.grid.length) { note = 'Profil-DB wird noch geladen – bitte gleich noch einmal versuchen.'; return; }
    try {
      const text = await f.text();
      const result = importText(text, app.grid);
      const name = f.name.replace(/\.[^.]+$/, '');
      if (result.kind === 'peq' && result.bands.length <= 8) {
        app.applyImportedBands(result.bands, result.preamp, name);
        note = `PEQ „${name}“ übernommen (${result.bands.length} Filter).${result.warnings.length ? ' ' + result.warnings.join(' ') : ''}`;
      } else if (result.kind === 'eqcurve') {
        const st = await app.refitCurve(result.values, name);
        note = st === 'ok' ? `GraphicEQ „${name}“ auf 8 Filter gefittet.` : `GraphicEQ „${name}“ konnte nicht gefittet werden (${st}).`;
      } else {
        pending = { name, result };
      }
    } catch (err) {
      note = (err as Error).message;
    }
  }

  async function refitImported() {
    if (!pending || pending.result.kind !== 'peq') return;
    const f = Float64Array.from(app.grid);
    const eq = Array.from(responseDb(pending.result.bands, new FreqGrid(f)));
    const n = pending.result.bands.length;
    const st = await app.refitCurve(eq, pending.name);
    note = st === 'ok' ? `${n} Filter auf 8 neu gefittet (${app.lastFitMs?.toFixed(0)} ms).` : `Neu fitten fehlgeschlagen (${st}).`;
    pending = null;
  }
  function takeFirst8() {
    if (!pending || pending.result.kind !== 'peq') return;
    app.applyImportedBands(pending.result.bands, pending.result.preamp, pending.name);
    pending = null;
  }
  async function asTarget() {
    if (!pending || pending.result.kind !== 'curve') return;
    const id = await app.addCustomTarget(pending.name, pending.result.values);
    pending = null;
    if (app.current.measurement) {
      const t0 = performance.now();
      await app.setTarget(id);
      note = `Target „${app.current.targetName}“ importiert, Fit in ${(performance.now() - t0).toFixed(0)} ms.`;
    } else note = 'Target gespeichert. Für einen Fit zuerst einen Kopfhörer wählen oder eine Messung importieren.';
  }
  async function asMeasurement() {
    if (!pending || pending.result.kind !== 'curve') return;
    app.setMeasurement(pending.name, pending.result.values);
    pending = null;
    if (!app.current.target) await app.setTarget('harman-over-ear-2018-without-bass');
    else await app.refit();
  }

  let saveName = $state<string | null>(null);
  let confirmReset = $state(false);
  function startSave() {
    saveName = app.current.name && app.current.origin !== 'device' ? app.current.name : 'Mein Profil';
  }
  async function confirmSave() {
    const name = saveName?.trim();
    saveName = null;
    if (!name) return;
    await app.saveCustom(name);
    note = `„${name}“ gespeichert.`;
  }
  async function exportBackup() {
    try {
      await saveText(`dawntune-backup-${new Date().toISOString().slice(0, 10)}.json`, app.backup(), 'application/json');
    } catch (err) {
      note = `Backup: ${(err as Error).message}`;
    }
  }
  async function importBackup(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!f) return;
    try { await app.restore(await f.text()); note = 'Sicherung wiederhergestellt.'; } catch (err) { note = (err as Error).message; }
  }
  async function exportEapo() {
    try {
      await copyText(toEapo(app.current.bands, app.current.preamp));
      note = 'Als Equalizer-APO-Text kopiert (Shelf-Q in RBJ-Form umgerechnet).';
    } catch (err) {
      note = `Kopieren: ${(err as Error).message}`;
    }
  }
</script>

<section class="panel">
  <div class="title">
    <h2>{app.current.name || 'Kein Profil'}</h2>
    {#if app.current.label}<span class="chip">{app.current.label}{model ? ` · ${FORM_LABEL[model.form]}` : ''}</span>{/if}
    {#if app.current.approx}<span class="chip warn" title="crinacle-Rohdaten fehlen in AutoEq; Messung aus der EQ-Kurve rekonstruiert">Messung genähert</span>{/if}
    {#if app.current.origin === 'manual'}<span class="chip">bearbeitet</span>{/if}
  </div>

  {#if model && model.profiles.length > 1}
    <div class="variants">
      {#each model.profiles as p (p.id)}
        <button class="chip v" class:on={p.id === app.current.dbId} onclick={() => app.selectModel(model, p.id)}>
          {p.source}{p.rig ? ` · ${p.rig}` : ''}{p.recommended ? ' ★' : ''}
        </button>
      {/each}
    </div>
  {/if}

  {#if hasMeas}
    <div class="ctrl">
      <label for="tgt">Target</label>
      <select id="tgt" value={app.current.targetId ?? ''} onchange={(e) => app.setTarget((e.currentTarget as HTMLSelectElement).value)}>
        {#if app.customTargets.length}
          <optgroup label="Eigene">{#each app.customTargets as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
        {/if}
        <optgroup label="AutoEq">{#each targets as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</optgroup>
      </select>

      <label for="bass">Bass</label>
      <div class="slider"><input id="bass" type="range" min="0" max="12" step="0.5" value={app.current.opts.bassBoost ?? 0} onchange={(e) => app.setOpts({ bassBoost: Number((e.currentTarget as HTMLInputElement).value) })} /><span class="num">{(app.current.opts.bassBoost ?? 0).toFixed(1)} dB</span></div>

      <label for="tilt">Tilt</label>
      <div class="slider"><input id="tilt" type="range" min="-1" max="1" step="0.1" value={app.current.opts.tilt ?? 0} onchange={(e) => app.setOpts({ tilt: Number((e.currentTarget as HTMLInputElement).value) })} /><span class="num">{(app.current.opts.tilt ?? 0).toFixed(1)} dB/Okt</span></div>

      <label for="treble">Höhen max</label>
      <div class="slider"><input id="treble" type="range" min="-6" max="6" step="0.5" value={app.current.opts.trebleMaxGain ?? 6} onchange={(e) => app.setOpts({ trebleMaxGain: Number((e.currentTarget as HTMLInputElement).value) })} /><span class="num">{(app.current.opts.trebleMaxGain ?? 6).toFixed(1)} dB</span></div>
    </div>
    <div class="fitinfo muted">
      {#if app.fitting}Fitte …{:else if app.current.refit && app.lastFitMs !== null}Neu gefittet in {app.lastFitMs.toFixed(0)} ms{/if}
      {#if app.current.dbId && app.current.refit}<button class="link" onclick={() => model && app.selectModel(model, app.current.dbId)}>Original</button>{/if}
    </div>
  {/if}

  <div class="tools">
    <button onclick={() => fileInput?.click()}>Importieren …</button>
    <button onclick={startSave}>Speichern</button>
    <button class="ghost" onclick={exportEapo} title="Equalizer-APO-Format">Kopieren</button>
    <button class="ghost" onclick={() => (confirmReset = true)} title="Alle Bänder 0 dB, Preamp und Pegel 0 dB">Zurücksetzen</button>
    <span class="spacer"></span>
    <button class="ghost" onclick={exportBackup}>Backup</button>
    <button class="ghost" onclick={() => backupInput?.click()}>Wiederherstellen</button>
    <input bind:this={fileInput} type="file" accept=".txt,.csv,.json,.tsv,.frd" hidden onchange={onFile} />
    <input bind:this={backupInput} type="file" accept=".json" hidden onchange={importBackup} />
  </div>

  {#if pending}
    <div class="pending">
      {#if pending.result.kind === 'peq'}
        <p>„{pending.name}“ hat {pending.result.bands.length} Filter, das Gerät hat 8.</p>
        <div class="row"><button class="primary" onclick={refitImported}>Auf 8 neu fitten</button><button onclick={takeFirst8}>Erste 8 übernehmen</button><button class="ghost" onclick={() => (pending = null)}>Abbrechen</button></div>
      {:else if pending.result.kind === 'curve'}
        <p>„{pending.name}“ ist eine Frequenzkurve.{#if pending.result.warnings.length} <span class="muted">{pending.result.warnings.join(' ')}</span>{/if}</p>
        <div class="row"><button class="primary" onclick={asTarget}>Als Target</button><button onclick={asMeasurement}>Als Messung</button><button class="ghost" onclick={() => (pending = null)}>Abbrechen</button></div>
      {/if}
    </div>
  {/if}
  {#if confirmReset}
    <div class="pending">
      <p>EQ auf <b>flach</b> zurücksetzen? Alle 8 Bänder 0 dB, Preamp und Pegel 0 dB{app.settings.autoSend ? ' – wird sofort aufs Gerät geschrieben' : ''}. Rückgängig mit Strg+Z.</p>
      <div class="row">
        <button class="primary" onclick={() => { confirmReset = false; app.resetFlat(); note = 'EQ zurückgesetzt.'; }}>Zurücksetzen</button>
        <button class="ghost" onclick={() => (confirmReset = false)}>Abbrechen</button>
      </div>
    </div>
  {/if}
  {#if saveName !== null}
    <form class="savebox" onsubmit={(e) => { e.preventDefault(); void confirmSave(); }}>
      <!-- svelte-ignore a11y_autofocus -->
      <input type="text" bind:value={saveName} aria-label="Profilname" autofocus onkeydown={(e) => e.key === 'Escape' && (saveName = null)} />
      <button class="primary" type="submit">OK</button>
      <button class="ghost" type="button" onclick={() => (saveName = null)}>Abbrechen</button>
    </form>
  {/if}
  {#if note}<p class="note">{note}</p>{/if}

  {#if app.customProfiles.length}
    <details class="own">
      <summary>Eigene Profile ({app.customProfiles.length})</summary>
      {#each app.customProfiles as c (c.id)}
        <div class="ownrow"><button class="link" onclick={() => app.loadCustom(c)}>{c.name}</button><button class="ghost small" onclick={() => app.deleteCustom(c.id)} aria-label="Löschen">×</button></div>
      {/each}
    </details>
  {/if}
</section>

<style>
  .panel { display: flex; flex-direction: column; gap: 14px; }
  .title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  h2 { font-size: 18px; font-weight: 650; margin: 0; letter-spacing: -0.01em; }
  .chip.warn { color: var(--warn); }
  .variants { display: flex; gap: 6px; flex-wrap: wrap; }
  .v { border: 1px solid transparent; cursor: pointer; padding: 4px 10px; }
  .v.on { border-color: var(--accent); color: var(--fg); }
  .ctrl { display: grid; grid-template-columns: 74px 1fr; gap: 8px 12px; align-items: center; }
  .ctrl label { color: var(--muted); font-size: 13px; }
  .slider { display: grid; grid-template-columns: 1fr 86px; gap: 10px; align-items: center; }
  .slider span { text-align: right; font-size: 13px; }
  select { width: 100%; }
  .fitinfo { font-size: 12.5px; min-height: 18px; display: flex; gap: 10px; }
  .link { background: none; border: none; padding: 0; color: var(--accent); cursor: pointer; }
  .tools { display: flex; gap: 6px; flex-wrap: wrap; }
  .spacer { flex: 1; }
  .pending { background: var(--surface); border-radius: var(--radius); padding: 10px 12px; }
  .pending p { margin: 0 0 8px; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .savebox { display: flex; gap: 6px; }
  .savebox input { flex: 1; }
  .note { margin: 0; font-size: 13px; color: var(--muted); }
  .own summary { cursor: pointer; color: var(--muted); }
  .ownrow { display: flex; justify-content: space-between; align-items: center; padding: 3px 0; }
  .small { padding: 2px 8px; }
</style>
