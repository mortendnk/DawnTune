<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../app/state.svelte';
  import { connection } from '../device/connection.svelte';
  import BandTable from './BandTable.svelte';
  import Curve from './Curve.svelte';
  import DebugPanel from './DebugPanel.svelte';
  import Level from './Level.svelte';
  import ProfilePanel from './ProfilePanel.svelte';
  import Search from './Search.svelte';
  import StatusBar from './StatusBar.svelte';
  import { t } from '../i18n/index.svelte';

  let searchEl: HTMLInputElement | undefined = $state();

  onMount(() => {
    void app.init().then(() => connection.init());
  });

  const SEMI = Math.pow(2, 1 / 12);

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    const typing = el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA';
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void app.send(true); return; }
    if (typing) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) app.redo(); else app.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); app.redo(); return; }
    if (mod || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); searchEl?.focus(); searchEl?.select(); return; }
    if (/^[1-8]$/.test(e.key)) { app.selected = Number(e.key) - 1; return; }
    const b = app.current.bands[app.selected];
    if (!b) return;
    let patch: Partial<typeof b> | null = null;
    if (e.key === 'ArrowLeft') patch = { freq: b.freq / (e.shiftKey ? SEMI ** 4 : SEMI ** 0.5) };
    if (e.key === 'ArrowRight') patch = { freq: b.freq * (e.shiftKey ? SEMI ** 4 : SEMI ** 0.5) };
    if (e.key === 'ArrowUp') patch = { gain: b.gain + (e.shiftKey ? 1 : 0.1) };
    if (e.key === 'ArrowDown') patch = { gain: b.gain - (e.shiftKey ? 1 : 0.1) };
    if (e.key === ']' || e.key === 'PageUp') patch = { q: b.q * (e.shiftKey ? 1.25 : 1.05) };
    if (e.key === '[' || e.key === 'PageDown') patch = { q: b.q / (e.shiftKey ? 1.25 : 1.05) };
    if (patch) {
      e.preventDefault();
      if (!e.repeat) app.beginEdit();
      app.setBand(app.selected, patch);
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<StatusBar />

{#if connection.status === 'connected' && !app.settings.hintDone}
  <div class="hint">
    <span><b>{t('hint.title')}</b> {t('hint.text')}</span>
    <button class="ghost" onclick={() => app.setSetting('hintDone', true)}>{t('hint.done')}</button>
  </div>
{/if}

<main>
  <section class="left">
    <div class="curve"><Curve /></div>
    <div class="bands"><BandTable /></div>
  </section>
  <aside class="right">
    <div class="search"><Search bind:inputEl={searchEl} /></div>
    <div class="levelbox"><Level /></div>
    <div class="profile"><ProfilePanel /></div>
  </aside>
</main>

{#if app.settings.showDebug}
  <section class="debug"><DebugPanel /></section>
{/if}

<footer class="keys muted">
  <span><kbd>/</kbd> {t('keys.search')}</span><span><kbd>Enter</kbd> {t('keys.select')}</span><span><kbd>1</kbd>–<kbd>8</kbd> {t('keys.band')}</span>
  <span><kbd>←</kbd><kbd>→</kbd> {t('keys.freq')}</span><span><kbd>↑</kbd><kbd>↓</kbd> {t('keys.gain')}</span><span><kbd>[</kbd><kbd>]</kbd>/{t('keys.q')}</span>
  <span><kbd>Shift</kbd> {t('keys.coarse')}</span><span><kbd>{t('keys.ctrl')}</kbd>+<kbd>Z</kbd> {t('keys.undo')}</span><span><kbd>{t('keys.ctrl')}</kbd>+<kbd>S</kbd> {t('keys.send')}</span>
</footer>

<style>
  main {
    display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 24px; padding: 20px; max-width: 1500px; margin: 0 auto;
  }
  .left { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .curve { height: clamp(280px, 48vh, 520px); background: var(--bg-2); border-radius: 14px; overflow: hidden; }
  .right { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
  .hint { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 20px; font-size: 13px; background: color-mix(in srgb, var(--warn) 10%, var(--bg)); border-bottom: 1px solid var(--line); }
  .debug { padding: 0 20px 20px; max-width: 1500px; margin: 0 auto; }
  .keys { display: flex; flex-wrap: wrap; gap: 6px 18px; justify-content: center; padding: 6px 20px 18px; font-size: 12px; }
  kbd { font: inherit; font-size: 11px; padding: 1px 5px; border-radius: 4px; background: var(--surface-2); color: var(--muted); margin: 0 1px; }
  @media (max-width: 900px) {
    /* Phone: search on top, then level, curve, band list, profile/target */
    main { display: flex; flex-direction: column; padding: 12px; gap: 16px; }
    .left, .right { display: contents; }
    .search { order: 1; }
    .levelbox { order: 2; }
    .curve { order: 3; height: 40vh; }
    .bands { order: 4; }
    .profile { order: 5; }
    .keys { display: none; }
  }
</style>
