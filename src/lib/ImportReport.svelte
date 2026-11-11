<script>
  import { reviewImportWarning } from './imports.js';
  let { collection, onchange, disabled = false } = $props();
  const report = $derived(collection?.['x-freeman']?.import);
  const unreviewed = $derived((report?.warnings ?? []).filter((warning) => warning.runtime === true && warning.reviewed !== true).length);
</script>

{#if report?.format === 'bruno' && report.version === 1}
  <details class="card" open={report.warnings?.length > 0}>
    <summary>Bruno import · {report.warnings?.length ?? 0} conversion notices{unreviewed ? ` · ${unreviewed} need review` : ''}</summary>
    <p class="muted">Original source files are retained in this collection. Review notices before running imported endpoints.</p>
    <p class="muted">Notices describe the initial conversion and remain available after edits.</p>
    <p class="muted">Unreviewed notices about request behavior block affected requests and workflows. Review the source and handle the difference before allowing execution. Scripts and unsupported auth or body formats must also be removed, disabled, or replaced.</p>
    {#each report.warnings ?? [] as warning, index}
      <article>
        <strong>{warning.path}{warning.block ? ` · ${warning.block}` : ''}</strong>
        <p>{warning.message}</p>
        {#if warning.runtime}
          <label class="inline"><input type="checkbox" checked={warning.reviewed === true} {disabled} onchange={(event) => onchange(reviewImportWarning(collection, index, event.currentTarget.checked))} />Reviewed and handled — allow affected requests</label>
        {/if}
      </article>
    {/each}
    <details>
      <summary>Original sources ({report.sources?.length ?? 0})</summary>
      <p class="muted">These are the originals from import time. Endpoint edits are saved in the converted collection.</p>
      {#each report.sources ?? [] as source}
        <details><summary>{source.path}</summary><pre>{source.content}</pre></details>
      {/each}
    </details>
  </details>
{/if}
