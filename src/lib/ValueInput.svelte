<script>
  import { onDestroy } from 'svelte';
  let { value, onchange, label = 'Value', disabled = false, onpending = () => {} } = $props();
  let draft = $state(null);
  let error = $state('');
  const kind = $derived(value === null ? 'null' : typeof value === 'object' ? 'json' : typeof value);
  const display = $derived(draft ?? (typeof value === 'string' ? value : JSON.stringify(value)));
  function update(raw) {
    try {
      let parsed = raw;
      if (kind === 'number') { if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error('Enter a finite number.'); parsed = Number(raw); }
      if (kind === 'json') parsed = JSON.parse(raw);
      onchange(parsed); draft = null; error = ''; onpending(false);
    } catch (e) { draft = raw; error = e.message; onpending(true); }
  }
  function changeKind(type) { draft = null; error = ''; onpending(false); onchange({ string: '', number: 0, boolean: false, null: null, json: {} }[type]); }
  onDestroy(() => onpending(false));
</script>
<div class="value-input">
  <label>{label} type<select value={kind} {disabled} onchange={(e) => changeKind(e.currentTarget.value)}><option value="string">Text / variable</option><option value="number">Number</option><option value="boolean">Boolean</option><option value="null">Null</option><option value="json">JSON</option></select></label>
  {#if kind === 'boolean'}<label>{label}<select value={String(value)} {disabled} onchange={(e) => onchange(e.currentTarget.value === 'true')}><option value="true">true</option><option value="false">false</option></select></label>
  {:else if kind !== 'null'}<label>{label}<input value={display} {disabled} oninput={(e) => update(e.currentTarget.value)} /></label>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>
