<script lang="ts">
  const hasHid = typeof navigator !== 'undefined' && 'hid' in navigator;
</script>

<main>
  <h1>DawnTune</h1>
  {#if !hasHid}
    <p class="warn">Dieser Browser hat kein WebHID. Bitte Chrome oder Edge verwenden.</p>
  {/if}
</main>

<style>
  main {
    padding: 24px;
  }
  .warn {
    color: var(--warn);
  }
</style>
