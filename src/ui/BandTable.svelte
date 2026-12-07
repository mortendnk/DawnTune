<script lang="ts">
  import { app } from '../app/state.svelte';
  import { t } from '../i18n/index.svelte';
  import { autoPreampDb } from '../core/dsp';
  import type { FilterTypeName } from '../core/types';

  // Narrow screens: short forms (LS/HS/PK/LP/HP) so the type column doesn't get cut off
  let narrow = $state(typeof matchMedia !== 'undefined' && matchMedia('(max-width: 600px)').matches);
  $effect(() => {
    const mq = matchMedia('(max-width: 600px)');
    const on = () => (narrow = mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  });
  const TYPES: FilterTypeName[] = ['PK', 'LS', 'HS', 'LP', 'HP'];

  function num(e: Event): number | null {
    const v = Number((e.currentTarget as HTMLInputElement).value.replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  function edit(i: number, key: 'freq' | 'gain' | 'q', e: Event) {
    const v = num(e);
    if (v === null) return;
    app.beginEdit();
    app.setBand(i, { [key]: v });
  }
  function setType(i: number, e: Event) {
    app.beginEdit();
    app.setBand(i, { type: (e.currentTarget as HTMLSelectElement).value as FilterTypeName });
  }
  const fmtF = (f: number) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)}k` : `${f}`);
</script>

<div class="table" role="grid">
  <div class="head">
    <span>#</span><span>{t('bands.type')}</span><span>{t('bands.freq')}</span><span>{t('bands.gain')}</span><span>{t('bands.q')}</span>
  </div>
  {#each app.current.bands as b, i (i)}
    <div class="row" class:sel={i === app.selected} role="row" tabindex="-1" onclick={() => (app.selected = i)} onkeydown={() => {}}>
      <span class="idx">{i + 1}</span>
      <select value={b.type} onchange={(e) => setType(i, e)} aria-label={t('bands.typeAria', { n: i + 1 })}>
        {#each TYPES as ty (ty)}<option value={ty}>{narrow ? ty : t(`bands.${ty}`)}</option>{/each}
      </select>
      <label class="field"><input class="num" type="text" inputmode="decimal" value={b.freq} onchange={(e) => edit(i, 'freq', e)} aria-label={t('bands.freqAria', { n: i + 1 })} title={fmtF(b.freq) + ' Hz'} /><span>Hz</span></label>
      <label class="field"><input class="num" type="text" inputmode="decimal" value={b.type === 'LP' || b.type === 'HP' ? '–' : b.gain.toFixed(1)} disabled={b.type === 'LP' || b.type === 'HP'} onchange={(e) => edit(i, 'gain', e)} aria-label={t('bands.gainAria', { n: i + 1 })} /><span>dB</span></label>
      <label class="field"><input class="num" type="text" inputmode="decimal" value={b.q.toFixed(2)} onchange={(e) => edit(i, 'q', e)} aria-label={t('bands.qAria', { n: i + 1 })} /></label>
    </div>
  {/each}
  <div class="pre">
    <span class="lbl">{t('bands.preamp')}</span>
    <input type="range" min="-30" max="0" step="0.1" value={app.current.preamp}
      onpointerdown={() => app.beginEdit()}
      oninput={(e) => app.setPreamp(Number((e.currentTarget as HTMLInputElement).value), false)}
      onchange={() => app.commit()} aria-label={t('bands.preamp')} />
    <span class="num val">{app.current.preamp.toFixed(1)} dB</span>
    <button class="ghost small" onclick={() => { app.beginEdit(); app.setPreamp(autoPreampDb(app.current.bands)); }} title={t('bands.autoTitle')}>{t('bands.auto')}</button>
  </div>
  {#if app.issues.length}
    <div class="issues">{#each app.issues as m (m)}<div>{m}</div>{/each}</div>
  {/if}
</div>

<style>
  .table { display: flex; flex-direction: column; gap: 2px; }
  .head, .row { display: grid; grid-template-columns: 22px minmax(92px, 1.2fr) 1fr 1fr 0.8fr; gap: 8px; align-items: center; }
  .head { font-size: 11px; color: var(--faint); text-transform: uppercase; letter-spacing: 0.05em; padding: 0 8px 4px; }
  .row { padding: 3px 8px; border-radius: 8px; cursor: default; }
  .row.sel { background: var(--surface-2); }
  .idx { color: var(--faint); font-size: 12px; }
  .row.sel .idx { color: var(--accent); font-weight: 600; }
  .row select, .row input { width: 100%; padding: 5px 8px; background: transparent; }
  .row:hover select, .row:hover input, .row.sel select, .row.sel input { background: var(--surface); }
  .field { display: flex; align-items: center; gap: 4px; }
  .field span { color: var(--faint); font-size: 12px; }
  .row input { text-align: right; }
  .pre { display: grid; grid-template-columns: 80px 1fr 70px auto; gap: 10px; align-items: center; padding: 10px 8px 0; }
  .lbl { color: var(--muted); }
  .val { text-align: right; }
  .small { padding: 4px 10px; }
  .issues { color: var(--warn); font-size: 12.5px; padding: 8px; }
  @media (max-width: 600px) {
    .head, .row { grid-template-columns: 16px 62px 1.2fr 1fr 0.9fr; gap: 4px; }
    .row { padding: 2px 2px; }
    .field span { display: none; }
    .row select, .row input { padding: 6px 4px; }
    .pre { grid-template-columns: 56px 1fr 62px auto; gap: 6px; padding: 10px 2px 0; }
  }
</style>
