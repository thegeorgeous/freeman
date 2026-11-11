<script>
  import Tree from './Tree.svelte';
  import { isFolder, methodOf } from './tree-utils.js';
  let { items = [], path = [], selected = '', onselect, disabled = false } = $props();
</script>

<ul class="tree">
  {#each items as item, index}
    <li>
      {#if isFolder(item)}
        <details open><summary>{item.name ?? '(unnamed folder)'}</summary><Tree items={item.item} path={[...path, index]} {selected} {onselect} {disabled} /></details>
      {:else}
        <button class:selected={selected === [...path, index].join('.')} {disabled} onclick={() => onselect([...path, index])}>
          <span class="method method-{methodOf(item).toLowerCase()}">{methodOf(item)}</span> {item.name ?? '(unnamed request)'}
        </button>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .tree { list-style: none; margin: 0; padding-left: 0.75rem; }
  button { width: 100%; text-align: left; border: 0; padding: 0.6rem 0.3rem; background: transparent; border-radius: 0; }
  button.selected { background: var(--border); }
  .method { display: inline-block; min-width: 4.5em; font-size: 0.8em; }
  summary { cursor: pointer; padding: 0.5rem 0; }
</style>
