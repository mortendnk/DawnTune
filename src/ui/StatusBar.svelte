<script lang="ts">
  import { app } from '../app/state.svelte';
  import { connection } from '../device/connection.svelte';
  import { i18n, LANGS, t } from '../i18n/index.svelte';

  const hid = connection.canPair;
  const syncText = $derived(t(`status.${app.sync}`));
  /** Cycles through the languages; the choice is stored in the settings. */
  function nextLang() {
    const next = LANGS[(LANGS.indexOf(i18n.lang) + 1) % LANGS.length]!;
    app.setSetting('lang', next);
  }
</script>

<header class="bar">
  <div class="brand">
    <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M8 40 C18 40 20 22 28 22 S38 46 46 42 S54 28 56 28" /></svg>
    DawnTune
  </div>

  <div class="conn">
    {#if connection.status === 'connected'}
      <span class="dot {app.sync}" title={syncText}></span>
      <span>{connection.kind === 'mock' ? 'Mock' : 'Dawn Pro 2'}</span>
      {#if connection.firmware}<span class="muted wide">FW {connection.firmware}</span>{/if}
      {#if connection.snapshot}
        <span class="muted wide" title={t('status.eqIndexTitle')}>EQ {connection.snapshot.index}</span>
        <span class="muted wide" title={t('status.globalGainTitle')}>Global {(connection.snapshot.globalGainRaw / 256).toFixed(1)} dB</span>
      {/if}
      <span class="sync {app.sync}">{syncText}</span>
      {#if connection.error}<span class="err" title={connection.error}>{connection.error}</span>{/if}
      {#if connection.kind !== 'mock'}
        <span class="chip eqhint wide" title={t('status.ledTitle')}>{t('status.ledChip')}</span>
      {/if}
    {:else if connection.status === 'connecting'}
      <span class="muted">{t('status.connecting')}</span>
    {:else if connection.status === 'unsupported' || connection.status === 'error'}
      <span class="err" title={connection.error ?? ''}>{connection.error}</span>
    {:else if !hid}
      <span class="muted">{t('status.noWebHid')}</span>
    {:else}
      <span class="muted">{t('status.noDevice')}</span>
    {/if}
  </div>

  <div class="actions">
    {#if hid && connection.status !== 'connected'}
      <button class="primary" onclick={() => connection.pair()}>{t('status.pair')}</button>
    {/if}
    {#if connection.status !== 'connected'}
      <button onclick={() => connection.useMock()} title={t('status.mockTitle')}>{t('status.mock')}</button>
    {/if}
    {#if connection.status === 'connected' && (!app.settings.autoSend || app.sync === 'dirty' || app.sync === 'error')}
      <button class="primary" onclick={() => app.send(true)} disabled={app.sync === 'sending' || app.sync === 'blocked'} title={t('status.sendTitle')}>{t('status.send')}</button>
    {/if}
    <label class="toggle" title={t('status.autoSendTitle')}>
      <input type="checkbox" checked={app.settings.autoSend} onchange={(e) => app.setSetting('autoSend', (e.currentTarget as HTMLInputElement).checked)} />
      {t('status.autoSend')}
    </label>
    <button class="ghost lang" onclick={nextLang} title={t('lang.switch')} aria-label={t('lang.switch')}>{i18n.lang.toUpperCase()}</button>
    <button class="ghost icon" onclick={() => app.setSetting('theme', app.settings.theme === 'dark' ? 'light' : 'dark')} aria-label={t('status.theme')} title={t('status.theme')}>
      {app.settings.theme === 'dark' ? '☀' : '☾'}
    </button>
    <button class="ghost icon" class:on={app.settings.showDebug} onclick={() => app.setSetting('showDebug', !app.settings.showDebug)} aria-label={t('status.debug')} title={t('status.debug')}>⌗</button>
  </div>
</header>
{#if app.syncMessage}
  <div class="msg" class:error={app.sync === 'error' || app.sync === 'blocked'}>{app.syncMessage}</div>
{/if}

<style>
  .bar { display: flex; align-items: center; gap: 18px; padding: 10px 20px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 650; letter-spacing: -0.01em; }
  .brand svg { width: 22px; height: 22px; fill: none; stroke: var(--accent); stroke-width: 6; stroke-linecap: round; }
  .conn { display: flex; align-items: center; gap: 10px; flex: 1; font-size: 13px; min-width: 0; }
  .conn .err { color: var(--err); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--faint); flex: none; transition: background 0.2s; }
  .dot.synced { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent); }
  .dot.dirty, .dot.sending { background: var(--warn); }
  .dot.error, .dot.blocked { background: var(--err); }
  .sync { color: var(--muted); }
  .eqhint { color: var(--warn); cursor: help; }
  .sync.synced { color: var(--ok); }
  .sync.dirty { color: var(--warn); }
  .sync.error, .sync.blocked { color: var(--err); }
  .actions { display: flex; align-items: center; gap: 8px; }
  .toggle { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); cursor: pointer; }
  .icon { width: 34px; padding: 6px 0; }
  .lang { padding: 6px 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; color: var(--muted); }
  .icon.on { color: var(--accent); }
  @media (max-width: 600px) {
    .bar { padding: 8px 12px; gap: 10px; }
    .wide, .toggle { display: none; }
    .conn { order: 3; flex-basis: 100%; }
  }
  .msg { padding: 7px 20px; font-size: 13px; color: var(--warn); background: var(--bg-2); border-bottom: 1px solid var(--line); }
  .msg.error { color: var(--err); }
</style>
