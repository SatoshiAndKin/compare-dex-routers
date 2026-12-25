<script lang="ts">
  let { src, lazy = false }: { src?: string; lazy?: boolean } = $props();
</script>

{#if src}
  {#key src}
    <img
      {src}
      alt=""
      loading={lazy ? "lazy" : "eager"}
      decoding="async"
      onerror={(event) => {
        (event.currentTarget as HTMLImageElement).hidden = true;
      }}
    />
  {/key}
{/if}

<style>
  img {
    flex: none;
    align-self: center;
    width: var(--token-icon-size, 1em);
    height: var(--token-icon-size, 1em);
    border-radius: 50%;
    object-fit: contain;
  }
</style>
