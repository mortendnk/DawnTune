<script lang="ts">
  import { onMount } from 'svelte';
  import { connection } from '../device/connection.svelte';
  import DebugPanel from './DebugPanel.svelte';

  onMount(() => {
    void connection.init();
  });
</script>

<main>
  <h1>DawnTune</h1>
  {#if connection.status === 'nohid'}
    <p class="warn">Dieser Browser hat kein WebHID. Bitte Chrome oder Edge verwenden (oder den Mock-Modus).</p>
  {/if}
  <DebugPanel />
</main>

<style>
  main { padding: 24px; max-width: 1200px; margin: 0 auto; }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 16px; }
  .warn { color: var(--warn); }
</style>
