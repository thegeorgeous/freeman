<script>
  let { catalog = null, error = '' } = $props();
  const endpoint = $derived(catalog?.endpoints.find((entry) => entry.endpoint === catalog.selectedEndpoint));
  const workflow = $derived(catalog?.workflows.find((entry) => entry.workflow === catalog.selectedWorkflow));
</script>

<div class="chat-context-bar">
  {#if error}<p class="error" role="alert">{error}</p>
  {:else if catalog}<details class="chat-context-panel">
    <summary><span class="chat-eyebrow">Workspace context</span><span class="chat-focus">{#if endpoint}<span class="chat-method">{endpoint.method}</span> {endpoint.name}{:else if workflow}{workflow.name}{:else}{catalog.workspace.view === 'ai-plan' ? 'Test plan review' : catalog.workspace.view === 'migration' ? 'Script conversion' : catalog.workspace.collection}{/if}</span><span class="muted">{catalog.workspace.section} · {catalog.workspace.environment}<br />{catalog.endpoints.length} endpoints · {catalog.workflows.length} workflows</span></summary>
    <div class="chat-context-body">
      <p>{catalog.workspace.collection} · {catalog.workspace.section}</p>
      {#if catalog.workspace.unappliedDraft}<p class="context-draft">Unapplied draft: AI sees the last applied request. Apply your changes to include them.</p>{/if}
      {#if endpoint}<h3>Variables in scope</h3>{#if !endpoint.variables.length}<p class="muted">No declared variables.</p>{/if}
        <ul class="chat-variable-list">{#each endpoint.variables as variable}<li><code>{variable.name}</code><small>{variable.source} · {variable.sensitive ? 'secret withheld' : variable.type} · {variable.available ? 'available' : 'missing'}</small></li>{/each}</ul>
        {#if endpoint.request.fields.length}<h3>Request fields</h3><ul class="chat-variable-list">{#each endpoint.request.fields as field}<li><code>{field.path}</code><small>{field.location} · {field.type}{field.variables.length ? ` · ${field.variables.join(', ')}` : ''}</small></li>{/each}</ul>{/if}
      {/if}
      <h3>Available endpoints</h3><ul class="chat-variable-list">{#each catalog.endpoints as entry}<li><span><span class="chat-method">{entry.method}</span> {entry.name}</span><small>{entry.folder || 'Collection'} · {entry.inputs.length} inputs</small></li>{/each}</ul>
      <details><summary>Inspect sent context</summary><pre>{JSON.stringify(catalog, null, 2)}</pre></details>
    </div>
  </details>{:else}<span class="muted">Open a collection to add API context.</span>{/if}
</div>
