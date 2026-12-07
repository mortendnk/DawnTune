<script lang="ts">
  /** Search field: focused at start, typing filters, Enter = pick first/highlighted model (→ auto-send). */
  import { onMount } from 'svelte';
  import { app } from '../app/state.svelte';
  import { t } from '../i18n/index.svelte';
  import { loadIndex, type ModelEntry } from '../db/db';
  import { FORM_LABEL, groupByForm, SearchIndex } from '../db/search';

  let { inputEl = $bindable() }: { inputEl?: HTMLInputElement } = $props();

  let query = $state('');
  let open = $state(false);
  let active = $state(0);
  let models: ModelEntry[] = [];
  let index = $state.raw<SearchIndex<ModelEntry> | null>(null);
  let loadError = $state<string | null>(null);

  let pendingEnter = false;

  onMount(() => {
    // Desktop: search focused immediately. Touch: no on-screen keyboard at start.
    if (!matchMedia('(pointer: coarse)').matches) inputEl?.focus();
    loadIndex()
      .then((m) => {
        models = m;
        index = new SearchIndex(m);
        // Enter pressed before the DB loaded: run it now
        if (pendingEnter) queueMicrotask(() => { pendingEnter = false; choose(0); });
      })
      .catch((e: Error) => (loadError = t('search.dbError', { msg: e.message })));
  });

  const custom = $derived(
    query.trim().length >= 1
      ? app.customProfiles.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 5)
      : [],
  );
  const results = $derived(index && query.trim() ? index.search(query, 30) : []);
  const groups = $derived(groupByForm(results));
  /** Flat list in display order for arrow keys/Enter. */
  const flat = $derived([...custom.map((c) => ({ kind: 'custom' as const, c })), ...groups.flatMap((g) => g.items.map((m) => ({ kind: 'db' as const, m })))]);

  $effect(() => { void query; void flat.length; active = 0; });

  function choose(k: number) {
    const item = flat[k];
    if (!item) return;
    if (item.kind === 'custom') app.loadCustom(item.c);
    else void app.selectModel(item.m);
    open = false;
    inputEl?.select();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); open = true; active = Math.max(0, Math.min(flat.length - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (!index && query.trim()) { pendingEnter = true; return; }
      choose(active);
    }
    else if (e.key === 'Escape') { open = false; inputEl?.blur(); }
  }

  function chooseRecent(modelKey: string, profileId: string) {
    const m = models.find((x) => x.key === modelKey);
    if (m) void app.selectModel(m, profileId);
  }

  const idxOf = (m: ModelEntry) => flat.findIndex((f) => f.kind === 'db' && f.m === m);
</script>

<div class="search">
  <div class="box">
    <svg viewBox="0 0 20 20" class="icon" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13l4 4" /></svg>
    <input
      bind:this={inputEl}
      bind:value={query}
      type="search"
      placeholder={index ? t('search.placeholder') : t('search.loading')}
      autocomplete="off"
      spellcheck="false"
      onkeydown={onKey}
      oninput={() => (open = true)}
      onfocus={() => (open = query.trim().length > 0)}
      onblur={() => setTimeout(() => (open = false), 150)}
      aria-label={t('search.aria')}
    />
    {#if query}<button class="ghost clear" onclick={() => { query = ''; inputEl?.focus(); }} aria-label={t('search.clear')}>×</button>{/if}
  </div>

  {#if open && flat.length}
    <div class="results" role="listbox">
      {#if custom.length}
        <div class="group">{t('search.own')}</div>
        {#each custom as c, k (c.id)}
          <button class="row" class:active={active === k} onmousedown={(e) => { e.preventDefault(); choose(k); }} role="option" aria-selected={active === k}>
            <span>{c.name}</span>
          </button>
        {/each}
      {/if}
      {#each groups as g (g.form)}
        <div class="group">{FORM_LABEL[g.form]}</div>
        {#each g.items as m (m.key)}
          {@const k = idxOf(m)}
          <button class="row" class:active={active === k} onmousedown={(e) => { e.preventDefault(); choose(k); }} role="option" aria-selected={active === k}>
            <span>{m.display}</span>
            <span class="src">{m.profiles[0]?.source}{m.profiles.length > 1 ? ` +${m.profiles.length - 1}` : ''}</span>
          </button>
        {/each}
      {/each}
    </div>
  {:else if open && query.trim() && index}
    <div class="results empty muted">{t('search.nothing')}</div>
  {/if}

  {#if loadError}<p class="err">{loadError}</p>{/if}

  {#if app.recents.length}
    <div class="recents">
      {#each app.recents as r (r.modelKey)}
        <button class="chip recent" class:on={app.current.modelKey === r.modelKey} onclick={() => chooseRecent(r.modelKey, r.profileId)}>{r.display}</button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .search { position: relative; display: flex; flex-direction: column; gap: 10px; }
  .box { position: relative; display: flex; align-items: center; }
  .icon { position: absolute; left: 12px; width: 16px; height: 16px; fill: none; stroke: var(--muted); stroke-width: 1.8; stroke-linecap: round; }
  .box input { width: 100%; padding: 11px 36px 11px 38px; font-size: 15px; border-radius: var(--radius); background: var(--surface); }
  .box input::-webkit-search-cancel-button { display: none; }
  .clear { position: absolute; right: 4px; padding: 4px 10px; font-size: 18px; color: var(--muted); }
  .results {
    position: absolute; top: 48px; left: 0; right: 0; z-index: 20; max-height: min(60vh, 460px); overflow: auto;
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 6px; box-shadow: 0 12px 40px rgb(0 0 0 / 0.35);
  }
  .results.empty { padding: 12px; }
  .group { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--faint); padding: 8px 10px 4px; }
  .row { display: flex; width: 100%; justify-content: space-between; gap: 10px; text-align: left; padding: 7px 10px; background: transparent; border-radius: 7px; }
  .row.active { background: var(--surface-2); }
  .src { color: var(--faint); font-size: 12px; white-space: nowrap; }
  .recents { display: flex; flex-wrap: wrap; gap: 6px; }
  .recent { cursor: pointer; border: none; padding: 4px 10px; }
  .recent.on { color: var(--accent); }
  .err { color: var(--err); margin: 0; }
</style>
