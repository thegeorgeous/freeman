<script>
  import { clone, endpoints, requestObject, uid } from './collection.js';
  import { newStep, workflowIssues } from './workflows.js';
  import RequestEditor from './RequestEditor.svelte';
  import ResponseFieldPicker from './ResponseFieldPicker.svelte';
  import ValueInput from './ValueInput.svelte';
  let { collection, workflow, onchange, onopenendpoint, onpending = () => {}, environment = [], results = [], disabled = false, focusedStep = null } = $props();
  let requestToAdd = $state('');
  let draftKeys = $state([]);
  const available = $derived(endpoints(collection));
  const issues = $derived(workflowIssues(collection, workflow, environment));
  function pending(key, value) {
    draftKeys = value ? [...new Set([...draftKeys, key])] : draftKeys.filter((k) => k !== key);
    onpending(draftKeys.length > 0);
  }
  function updateStep(id, patch) { onchange({ ...clone(workflow), steps: workflow.steps.map((s) => s.id === id ? { ...clone(s), ...patch } : clone(s)) }); }
  function updateBinding(step, id, patch) { updateStep(step.id, { bindings: step.bindings.map((b) => b.id === id ? { ...b, ...patch } : b) }); }
  function updateCheck(step, id, patch) { updateStep(step.id, { checks: step.checks.map((c) => c.id === id ? { ...c, ...patch } : c) }); }
  function move(index, delta) { const steps = clone(workflow.steps); [steps[index], steps[index + delta]] = [steps[index + delta], steps[index]]; onchange({ ...clone(workflow), steps }); }
  function add() {
    const requestId = requestToAdd || available[0]?.item.id;
    if (!requestId) return;
    onchange({ ...clone(workflow), steps: [...workflow.steps, newStep(requestId)] });
  }
  function resultFor(id) { return results.find((r) => r.stepId === id)?.response ?? null; }
  function sampleFor(id) {
    const result = resultFor(id); if (result) return result;
    const step = workflow.steps.find((s) => s.id === id);
    const saved = available.find((e) => e.item.id === step?.requestId)?.item.response?.[0];
    return saved ? { body: saved.body ?? '', headers: (saved.header ?? []).map((h) => [h.key, h.value]), status: saved.code, truncated: false } : null;
  }
  function setOverrides(step, request) {
    const base = requestObject(available.find((e) => e.item.id === step.requestId).item);
    const overrides = {};
    const next = typeof request === 'string' ? { method: 'GET', url: request } : request;
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
      if (JSON.stringify(base[key]) !== JSON.stringify(next[key])) overrides[key] = next[key] ?? null;
    }
    updateStep(step.id, { overrides });
  }
</script>

<section>
  <label>Workflow name<input value={workflow.name} {disabled} oninput={(e) => onchange({ ...clone(workflow), name: e.currentTarget.value })} /></label>
  <p class="muted">Steps run in this order. Bind earlier response fields to the variables used by later requests. Each occurrence runs once.</p>
  <fieldset {disabled}>
    {#each workflow.steps as step, index (step.id)}
      {@const endpoint = available.find((e) => e.item.id === step.requestId)}
      <article class="card" class:focused={focusedStep === step.id} id={`step-${step.id}`}>
        <div class="actions"><h3 class="grow">{index + 1}. {step.name || endpoint?.item.name || 'Missing endpoint'}</h3><button disabled={disabled || index === 0} onclick={() => move(index, -1)}>Up</button><button disabled={disabled || index === workflow.steps.length - 1} onclick={() => move(index, 1)}>Down</button><button onclick={() => onchange({ ...clone(workflow), steps: workflow.steps.filter((s) => s.id !== step.id) })}>Remove step</button></div>
        <label>Endpoint<select value={step.requestId} disabled={draftKeys.includes(step.id)} onchange={(e) => updateStep(step.id, { requestId: e.currentTarget.value, overrides: {}, convertedScripts: [] })}>{#if !endpoint}<option value={step.requestId}>Missing endpoint</option>{/if}{#each available as e}<option value={e.item.id}>{e.label}</option>{/each}</select></label>
        {#if step.convertedScripts?.length}<p class="muted">{step.convertedScripts.length} preserved scripts are replaced by this step’s inputs and checks. Changing their source requires a new conversion preview.</p>{/if}
        <div class="actions"><label class="grow">Step label (optional)<input value={step.name ?? ''} oninput={(e) => updateStep(step.id, { name: e.currentTarget.value })} /></label>{#if endpoint}<button onclick={() => onopenendpoint(endpoint.path)}>Edit shared endpoint</button>{/if}</div>
        <h3>Inputs</h3>
        {#each step.bindings ?? [] as binding (binding.id)}
          <div class="card compact">
            <div class="actions"><label class="grow">Use as variable<input value={binding.name} placeholder="orderId" oninput={(e) => updateBinding(step, binding.id, { name: e.currentTarget.value })} /></label><button onclick={() => updateStep(step.id, { bindings: step.bindings.filter((b) => b.id !== binding.id) })}>Remove input</button></div>
            <label>Value from<select value={binding.source === 'literal' ? 'literal' : binding.stepId} onchange={(e) => updateBinding(step, binding.id, e.currentTarget.value === 'literal' ? { source: 'literal', value: '', stepId: undefined, selector: undefined } : { source: 'body', stepId: e.currentTarget.value, selector: '', value: undefined })}>
              <option value="literal">Literal / environment variable</option>
              {#if binding.source !== 'literal' && !workflow.steps.slice(0, index).some((s) => s.id === binding.stepId)}<option value={binding.stepId}>Invalid source step</option>{/if}
              {#each workflow.steps.slice(0, index) as before, i}<option value={before.id}>{i + 1}. {before.name || available.find((e) => e.item.id === before.requestId)?.item.name || 'Missing endpoint'}</option>{/each}
            </select></label>
            {#if binding.source === 'literal'}<ValueInput value={binding.value} onchange={(value) => updateBinding(step, binding.id, { value })} label="Input" onpending={(value) => pending(binding.id, value)} />
            {:else}<ResponseFieldPicker source={binding.source} selector={binding.selector ?? ''} sample={sampleFor(binding.stepId)} onchange={(patch) => updateBinding(step, binding.id, patch)} />{/if}
          </div>
        {/each}
        <button onclick={() => updateStep(step.id, { bindings: [...(step.bindings ?? []), { id: uid(), name: '', source: 'literal', value: '' }] })}>+ Add input</button>
        <h3>Response checks</h3>
        {#each step.checks ?? [] as check (check.id)}
          <div class="card compact">
            <ResponseFieldPicker source={check.source} selector={check.selector ?? ''} sample={sampleFor(step.id)} onchange={(patch) => updateCheck(step, check.id, patch)} />
            <label>Check<select value={check.operator} onchange={(e) => updateCheck(step, check.id, { operator: e.currentTarget.value, expected: e.currentTarget.value === 'type' ? 'string' : check.expected ?? '' })}><option value="equals">Equals</option><option value="exists">Exists</option><option value="type">Has type</option></select></label>
            {#if check.operator === 'equals'}<ValueInput value={check.expected} onchange={(expected) => updateCheck(step, check.id, { expected })} label="Expected" onpending={(value) => pending(check.id, value)} />
            {:else if check.operator === 'type'}<label>Expected type<select value={check.expected} onchange={(e) => updateCheck(step, check.id, { expected: e.currentTarget.value })}>{#each ['string', 'number', 'boolean', 'object', 'array', 'null'] as type}<option value={type}>{type}</option>{/each}</select></label>{/if}
            <button onclick={() => updateStep(step.id, { checks: step.checks.filter((c) => c.id !== check.id) })}>Remove check</button>
          </div>
        {/each}
        <button onclick={() => updateStep(step.id, { checks: [...(step.checks ?? []), { id: uid(), source: 'status', selector: '', operator: 'equals', expected: 200 }] })}>+ Add check</button>
        {#if endpoint}
          <details class="card compact"><summary>Request overrides for this step · {Object.keys(step.overrides ?? {}).length} fields</summary><p class="muted">These edits apply only to this occurrence. Use Edit shared endpoint to change the request across all workflows.</p>
            {#key step.requestId}<RequestEditor item={{ ...endpoint.item, request: { ...requestObject(endpoint.item), ...(step.overrides ?? {}) } }} showName={false} onchange={(request) => setOverrides(step, request)} onpending={(value) => pending(step.id, value)} />{/key}
            <button onclick={() => updateStep(step.id, { overrides: {} })}>Reset overrides</button>
          </details>
        {/if}
      </article>
    {/each}
    <div class="actions"><label class="grow">Add endpoint<select aria-label="Add endpoint" bind:value={requestToAdd}><option value="">{available[0]?.label ?? 'Create an endpoint first'}</option>{#each available as e}<option value={e.item.id}>{e.label}</option>{/each}</select></label><button disabled={disabled || !available.length} onclick={add}>+ Add endpoint</button></div>
  </fieldset>
  {#if issues.length}<div class="card"><h3>Before this workflow can run</h3><ul class="error">{#each issues as issue}<li>{issue}</li>{/each}</ul></div>{/if}
</section>
