<script>
  import { onMount } from 'svelte';
  import { clone, endpoints, ensureRequestIds, extension, setWorkflows, uid } from './collection.js';
  import { previewScriptConversion } from './script-conversion.js';
  let { collection, onapply, disabled = false } = $props();
  let draft = $state(null);
  let snapshot = $state('');
  let name = $state('Converted workflow');
  let selection = $state('');
  let sequence = $state([]);
  let preview = $state(null);
  let error = $state('');
  const choices = $derived(draft ? endpoints(draft) : []);
  const stale = $derived(snapshot && JSON.stringify(collection) !== snapshot);
  onMount(() => {
    try { snapshot = JSON.stringify(collection); draft = ensureRequestIds(collection); selection = endpoints(draft)[0]?.item.id ?? ''; }
    catch (e) { error = e.message; }
  });
  function add() { if (selection) { sequence = [...sequence, { id: uid(), requestId: selection }]; preview = null; } }
  function move(index, delta) {
    const next = [...sequence]; [next[index], next[index + delta]] = [next[index + delta], next[index]]; sequence = next; preview = null;
  }
  function convert() {
    error = '';
    try { preview = previewScriptConversion(draft, sequence.map((step) => step.requestId), name.trim()); }
    catch (e) { error = e.message; }
  }
  function apply() {
    try {
      if (!preview?.convertible || stale || !name.trim()) throw new Error('Create a valid conversion preview from the current collection first.');
      const next = setWorkflows(draft, [...extension(draft).workflows, clone(preview.workflow)]);
      onapply(next, preview.workflow.id);
    } catch (e) { error = e.message; }
  }
</script>

<section class="card">
  <h1>Convert scripts to a workflow</h1>
  <p>Choose the requests in the order you want to run them. Freeman translates recognized variable writes and response assertions into editable inputs and checks. It does not run JavaScript or choose setup requests.</p>
  <p class="muted">Writes become values local to this workflow run. Saved environments remain unchanged. Original scripts stay preserved; standalone requests and unrelated workflows still require their own conversion.</p>
  {#if stale}<p class="error">The collection changed. Reopen conversion to build a fresh preview.</p>{/if}
  <fieldset disabled={disabled || !draft || !!stale}>
    <label>Converted workflow name<input value={name} oninput={(e) => { name = e.currentTarget.value; preview = null; }} /></label>
    <div class="actions"><label class="grow">Endpoint to convert<select bind:value={selection}>{#each choices as endpoint}<option value={endpoint.item.id}>{endpoint.label}</option>{/each}</select></label><button disabled={!selection || sequence.length >= 100} onclick={add}>Add conversion step</button></div>
    <ol>{#each sequence as step, index (step.id)}
      <li>{choices.find((entry) => entry.item.id === step.requestId)?.label}
        <button aria-label={`Move conversion step ${index + 1} up`} disabled={index === 0} onclick={() => move(index, -1)}>Up</button>
        <button aria-label={`Move conversion step ${index + 1} down`} disabled={index === sequence.length - 1} onclick={() => move(index, 1)}>Down</button>
        <button aria-label={`Remove conversion step ${index + 1}`} onclick={() => { sequence = sequence.filter((_, i) => i !== index); preview = null; }}>Remove</button>
      </li>
    {/each}</ol>
    <button disabled={!sequence.length || !name.trim()} onclick={convert}>Preview script conversion</button>
    {#if preview}
      <h2>Conversion preview</h2>
      {#each preview.diagnostics as diagnostic}<p class="error">{diagnostic}</p>{/each}
      {#each preview.workflow.steps as step, index}
        <article class="card"><h3>{index + 1}. {choices.find((entry) => entry.item.id === step.requestId)?.item.name}</h3>
          <p>{step.convertedScripts.length} scripts replaced · {step.bindings.length} inputs · {step.checks.length} checks</p>
          <ul>{#each step.bindings as binding}<li>{binding.name} ← {binding.source === 'literal' ? JSON.stringify(binding.value) : `step ${preview.workflow.steps.findIndex((entry) => entry.id === binding.stepId) + 1} · ${binding.source} ${binding.selector ?? ''}`}</li>{/each}
          {#each step.checks as check}<li>{check.name || 'Response check'} · {check.source} {check.selector ?? ''} · {check.operator} {check.expected === undefined ? '' : JSON.stringify(check.expected)}</li>{/each}</ul>
        </article>
      {/each}
      <details><summary>Original script analysis</summary>{#each preview.reports as report}<article><strong>Step {report.step} · {report.endpoint} · {report.event.listen}</strong><p>{report.supported ? 'Fully recognized' : report.diagnostics.join(' ')}</p><pre>{Array.isArray(report.event.script?.exec) ? report.event.script.exec.join('\n') : report.event.script?.exec}</pre></article>{/each}</details>
      <button class="primary" disabled={!preview.convertible} onclick={apply}>Apply converted workflow</button>
      {#if !preview.convertible}<p class="muted">No conversion will be applied while a selected script contains unsupported behavior. Handle the reported script or remove that endpoint from this sequence.</p>{/if}
    {/if}
  </fieldset>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</section>
