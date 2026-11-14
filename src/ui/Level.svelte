<script lang="ts">
  /** Großer Pegelregler (TASK.md §3): digital über den Pre-Gain des Geräts, als Offset auf den Profil-Preamp. */
  import { app } from '../app/state.svelte';

  const pct = $derived(((app.settings.level + 30) / 30) * 100);
</script>

<section class="level">
  <div class="head">
    <span class="lbl">Pegel</span>
    <span class="num val">{app.settings.level === 0 ? '0' : app.settings.level.toFixed(1)} dB</span>
  </div>
  <input
    type="range" min="-30" max="0" step="0.5" value={app.settings.level}
    style="--pct: {pct}%"
    oninput={(e) => app.setLevel(Number((e.currentTarget as HTMLInputElement).value), false)}
    onchange={(e) => app.setLevel(Number((e.currentTarget as HTMLInputElement).value), true)}
    aria-label="Pegel"
  />
  <div class="foot muted">
    <span>digital über Pre-Gain (gesamt {app.effectivePreamp.toFixed(1)} dB)</span>
    <label title="Nur aktivieren, wenn Gerätetest T5 gezeigt hat, dass der Pre-Gain ohne Speichern sofort wirkt. Sonst wird nach 500 ms Ruhe einmal gespeichert.">
      <input type="checkbox" checked={app.settings.levelLive} onchange={(e) => app.setSetting('levelLive', (e.currentTarget as HTMLInputElement).checked)} />
      live
    </label>
  </div>
</section>

<style>
  .level { display: flex; flex-direction: column; gap: 6px; background: var(--surface); border-radius: var(--radius); padding: 12px 14px; }
  .head { display: flex; justify-content: space-between; align-items: baseline; }
  .lbl { font-weight: 600; }
  .val { font-size: 18px; font-weight: 600; }
  input[type='range'] {
    appearance: none; width: 100%; height: 8px; border-radius: 99px; margin: 8px 0;
    background: linear-gradient(to right, var(--accent) var(--pct), var(--surface-2) var(--pct));
  }
  input[type='range']::-webkit-slider-thumb {
    appearance: none; width: 22px; height: 22px; border-radius: 50%; background: var(--fg); border: 3px solid var(--accent); cursor: pointer;
  }
  .foot { display: flex; justify-content: space-between; font-size: 12px; }
  .foot label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
</style>
