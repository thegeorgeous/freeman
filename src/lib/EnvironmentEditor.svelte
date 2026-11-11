<script>
  import { open, save, confirm } from '@tauri-apps/plugin-dialog';
  import { onMount, onDestroy, untrack } from 'svelte';
  import { clone } from './collection.js';
  import { environmentValueKind, environmentValueText, parseEnvironmentValue } from './environment-values.js';
  import { loadEnvironment, listEnvironments, loadSavedEnvironment, saveEnvironment, deleteEnvironment, exportEnvironment, previewEnvironment } from './api.js';
  let { rows, initialDocument = { name: 'Session', values: [] }, onchange, ondocument = () => {}, oneffective = () => {}, onloading = () => {}, onpending = () => {}, oninvalid = () => {}, disabled = false, bruno = false } = $props();
  let document = $state(untrack(() => clone(initialDocument)));
  let activeId = $state('');
  let library = $state([]);
  let baseline = $state(untrack(() => JSON.stringify(initialDocument)));
  let error = $state('');
  let notice = $state('');
  let loading = $state(false);
  let drafts = $state({});
  let valueErrors = $state({});
  let inherited = $state([]);
  let effectiveRows = $state([]);
  let inheritanceError = $state('');
  let previewPending = $state(false);
  let revision = $state(0);
  let previewToken = 0;
  let disposed = false;
  let manager;
  const current = $derived({ ...document, values: rows });
  const dirty = $derived(JSON.stringify(current) !== baseline);
  const invalid = $derived(Object.keys(drafts).length > 0);
  $effect(() => onpending(dirty || invalid));
  $effect(() => oninvalid(invalid || previewPending || !!inheritanceError));
  $effect(() => {
    const snapshot = clone(current); revision;
    ondocument(snapshot);
    const token = ++previewToken;
    const apply = (result) => { if (disposed || token !== previewToken) return; inherited = result.inherited; effectiveRows = result.values; oneffective(clone(result.values)); inheritanceError = ''; previewPending = false; };
    if (!snapshot['x-freeman']?.parentId && !snapshot['x-freeman']?.unresolvedParent) {
      apply({ values: snapshot.values, inherited: [] });
    } else {
      previewPending = true;
      previewEnvironment(snapshot).then(apply).catch((e) => { if (disposed || token !== previewToken) return; inherited = []; effectiveRows = []; oneffective([]); inheritanceError = String(e); previewPending = false; });
    }
  });
  onMount(() => { refresh().catch((e) => { if (!disposed) error = String(e); }); });
  onDestroy(() => { disposed = true; onpending(false); oninvalid(false); });
  async function refresh() { const result = await listEnvironments(); if (!disposed) { library = result; revision += 1; } }
  function parentAllowed(entry) {
    const visited = new Set(activeId ? [activeId] : []);
    let current = entry;
    while (current) {
      if (visited.has(current.id)) return false;
      visited.add(current.id); current = library.find((candidate) => candidate.id === current.parentId);
    }
    return true;
  }
  function setParent(id) {
    const extension = { version: 1, ...document['x-freeman'] };
    delete extension.parentId; delete extension.unresolvedParent;
    if (id) extension.parentId = id;
    document = { ...document, 'x-freeman': extension };
  }
  function override(entry) {
    const row = clone(entry.row);
    if (row.type === 'secret') { row.value = ''; delete row['x-freeman-secret']; }
    onchange([...rows, row]);
  }
  function install(value, id = '', imported = false) {
    document = clone(value); activeId = id; onchange(clone(value.values ?? []));
    drafts = {}; valueErrors = {};
    baseline = imported ? '' : JSON.stringify({ ...value, values: value.values ?? [] });
    error = ''; notice = '';
  }
  async function canReplace() { return !(dirty || invalid) || await confirm('Discard unsaved environment changes?', { title: 'Unsaved environment' }); }
  async function operation(action) {
    loading = true; error = ''; notice = ''; onloading(true);
    try { await action(); } catch (e) { if (!disposed) error = String(e); }
    finally { loading = false; onloading(false); }
  }
  async function select(id) {
    await operation(async () => {
      if (!await canReplace()) return;
      const value = id ? await loadSavedEnvironment(id) : { name: 'Session', values: [] };
      if (!disposed) install(value, id);
    });
  }
  async function pick() {
    await operation(async () => {
      if (!await canReplace()) return;
      const path = await open({ multiple: false, filters: [{ name: 'Postman or Bruno environment', extensions: ['json', 'bru'] }] });
      if (!path) return;
      const value = await loadEnvironment(path); if (!disposed) install(value, '', true);
    });
  }
  async function persist(as = false) {
    await operation(async () => {
      if (invalid) throw new Error('Fix invalid environment values before saving.');
      const result = await saveEnvironment(as ? null : activeId || null, clone(current));
      if (disposed) return;
      install(result.environment, result.id);
      const missing = (result.environment.values ?? []).filter((row) => row.type === 'secret' && !row.value && !row['x-freeman-secret'] && !row.disabled && row.enabled !== false).length;
      notice = ['Environment saved.', missing ? `${missing} enabled secret${missing === 1 ? '' : 's'} still need${missing === 1 ? 's' : ''} a value before running.` : 'Filled secret values use the OS keychain.', ...(result.warnings ?? [])].join(' ');
      await refresh();
    });
  }
  async function remove() {
    await operation(async () => {
      if (!await confirm(`Delete saved environment “${document.name}” and its stored secrets? Unsaved environment edits will also be discarded.`, { title: 'Delete environment' })) return;
      const warnings = await deleteEnvironment(activeId); if (disposed) return;
      install({ name: 'Session', values: [] }); await refresh(); notice = ['Environment deleted.', ...warnings].join(' ');
    });
  }
  async function exporting() {
    await operation(async () => {
      if (invalid) throw new Error('Fix invalid environment values before exporting.');
      const path = await save({ defaultPath: `${document.name || 'environment'}.postman_environment.json`, filters: [{ name: 'Postman environment', extensions: ['json'] }] });
      if (!path) return;
      await exportEnvironment(path, clone(current));
      if (!disposed) notice = 'Exported with secret values left blank. Enter them on the destination machine.';
    });
  }
  function update(index, patch) {
    onchange(rows.map((row, i) => {
      if (i !== index) return row;
      const next = { ...row, ...patch };
      if (patch.type !== undefined && patch.type !== 'secret') delete next['x-freeman-secret'];
      return next;
    }));
  }
  function editValue(index, text, patch = {}) {
    const row = { ...rows[index], ...patch };
    const kind = environmentValueKind(row);
    if (patch.type && patch.type !== 'secret') delete row['x-freeman-secret'];
    try {
      const value = row.type === 'secret'
        ? (text === '' ? '' : (parseEnvironmentValue(text, kind), text))
        : parseEnvironmentValue(text, kind);
      const nextDrafts = { ...drafts }; delete nextDrafts[index]; drafts = nextDrafts;
      const nextErrors = { ...valueErrors }; delete nextErrors[index]; valueErrors = nextErrors;
      update(index, { ...patch, value });
    } catch (e) {
      if (Object.keys(patch).length) update(index, patch);
      drafts = { ...drafts, [index]: text }; valueErrors = { ...valueErrors, [index]: e.message };
    }
  }
  function removeRow(index) {
    const reindex = (entries) => Object.fromEntries(Object.entries(entries).filter(([key]) => Number(key) !== index).map(([key, value]) => [Number(key) > index ? Number(key) - 1 : Number(key), value]));
    drafts = reindex(drafts); valueErrors = reindex(valueErrors); onchange(rows.filter((_, i) => i !== index));
  }
</script>

<section class="environment-switcher" aria-label="Active environment">
  <label>Environment<select aria-label="Active environment" disabled={disabled || loading} value={activeId} onchange={(event) => { const id = event.currentTarget.value; event.currentTarget.value = activeId; select(id); }}><option value="">{document.name === 'Session' ? 'Session (unsaved)' : document.name}</option>{#each library as entry}<option value={entry.id}>{entry.name}</option>{/each}</select></label>
  <div class="environment-summary"><span class="muted">{effectiveRows.filter((r) => r.enabled !== false && !r.disabled).length} {effectiveRows.filter((r) => r.enabled !== false && !r.disabled).length === 1 ? 'variable' : 'variables'}{dirty || invalid ? ' · Unsaved' : ''}</span><button class="quiet" disabled={disabled || loading} onclick={() => manager.showModal()}>Manage environments</button></div>
  {#if invalid || inheritanceError}<span class="error">Environment needs attention</span>{/if}
</section>
<dialog class="environment-dialog" bind:this={manager} aria-labelledby="environment-heading" oncancel={(event) => { if (loading) event.preventDefault(); }}>
  <div class="environment-heading"><div><h2 id="environment-heading">Environments</h2><p class="muted">{document.name} · {effectiveRows.filter((r) => r.enabled !== false && !r.disabled).length} active variables{dirty || invalid ? ' · Unsaved' : ''}</p></div><button disabled={loading} aria-label="Close environments" onclick={() => manager.close()}>Done</button></div>
  <p class="muted">{bruno ? 'Bruno variable rules: request values override folder values, then environment values, then collection defaults.' : 'Environment values override collection and folder defaults.'} Saved environments are available across collections on this machine.</p>
  <fieldset disabled={disabled || loading}>
    <div class="environment-metadata">
    <label>Saved environment<select value={activeId} onchange={(event) => { const id = event.currentTarget.value; event.currentTarget.value = activeId; select(id); }}><option value="">Session (unsaved)</option>{#each library as entry}<option value={entry.id}>{entry.name}</option>{/each}</select></label>
    <label>Environment name<input value={document.name} oninput={(event) => document = { ...document, name: event.currentTarget.value }} /></label>
    <label>Inherits from<select value={document['x-freeman']?.unresolvedParent ? '__unresolved' : document['x-freeman']?.parentId ?? ''} onchange={(event) => setParent(event.currentTarget.value)}><option value="">None</option>{#if document['x-freeman']?.unresolvedParent}<option value="__unresolved" disabled>Link imported parent: {document['x-freeman'].unresolvedParent}</option>{/if}{#if document['x-freeman']?.parentId && !library.some((entry) => entry.id === document['x-freeman'].parentId && parentAllowed(entry))}<option value={document['x-freeman'].parentId} disabled>Unavailable parent — choose another or None</option>{/if}{#each library.filter(parentAllowed) as entry}<option value={entry.id}>{entry.name}</option>{/each}</select></label>
    </div>
    <p class="muted">Saved parent changes apply to this environment. Enabled local variables override inherited values by name; disabled local rows use the parent's value again. Save local changes before editing a source environment.</p>
    {#if previewPending}<p class="muted" role="status">Loading inherited values…</p>{/if}
    {#if inheritanceError}<p class="error" role="alert">{inheritanceError}</p>{/if}
    {#if inherited.length}<h3>Inherited variables</h3>{#each inherited as entry}<div class="card"><strong>{entry.row.key}</strong>: {entry.row.type === 'secret' ? 'Secret (hidden)' : environmentValueText(entry.row.value)} <span class="muted">· From {entry.environmentName}{entry.overridden ? ' · Overridden here' : ''}</span><div class="actions"><button disabled={entry.overridden} aria-label={`Override inherited variable ${entry.row.key}`} onclick={() => override(entry)}>Override here</button><button aria-label={`Edit source environment ${entry.environmentName} for ${entry.row.key}`} onclick={() => select(entry.environmentId)}>Edit source</button></div></div>{/each}{/if}
    <h3>Local variables</h3>
    {#each rows as row, i}
      <div class="kv-row">
        <input type="checkbox" aria-label={`Enable variable ${i + 1}`} checked={row.enabled !== false && !row.disabled} onchange={(e) => update(i, { enabled: e.currentTarget.checked, disabled: false })} />
        <input aria-label={`Variable ${i + 1} name`} placeholder="Variable" value={row.key} oninput={(e) => update(i, { key: e.currentTarget.value })} />
        <div><div class="actions"><select aria-label={`Variable ${i + 1} value type`} value={environmentValueKind(row)} onchange={(e) => editValue(i, drafts[i] ?? environmentValueText(row.value), { 'x-freeman-valueType': e.currentTarget.value })}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Boolean</option><option value="object">JSON object / array</option></select>
        <input aria-label={`Variable ${i + 1} value`} type={row.type === 'secret' ? 'password' : 'text'} placeholder={row['x-freeman-secret'] ? 'Stored in keychain; enter to replace' : row.type === 'secret' ? 'Enter secret before running' : 'Value'} autocomplete="off" value={drafts[i] ?? environmentValueText(row.value)} oninput={(e) => editValue(i, e.currentTarget.value)} /></div>{#if valueErrors[i]}<p class="error" role="alert">Variable {i + 1}: {valueErrors[i]}</p>{/if}</div>
        <div class="actions"><label class="inline"><input type="checkbox" aria-label={`Secret variable ${i + 1}`} checked={row.type === 'secret'} onchange={(e) => editValue(i, drafts[i] ?? environmentValueText(row.value), { type: e.currentTarget.checked ? 'secret' : 'default', 'x-freeman-valueType': environmentValueKind(row) })} />Secret</label><button aria-label={`Remove variable ${i + 1}`} onclick={() => removeRow(i)}>Remove</button></div>
      </div>
    {/each}
    <div class="actions environment-actions"><button onclick={() => onchange([...rows, { key: '', value: '', enabled: true }])}>+ Add variable</button><button onclick={pick}>Load environment…</button><button class="primary" disabled={invalid || previewPending || !!inheritanceError} onclick={() => persist()}>Save environment</button><button disabled={invalid || previewPending || !!inheritanceError} onclick={() => persist(true)}>Save environment as new</button><button disabled={invalid || previewPending || !!inheritanceError} onclick={exporting}>Export environment…</button><button disabled={!activeId} onclick={remove}>Delete environment</button><button onclick={() => select('')}>Clear environment</button><button onclick={() => operation(refresh)}>Refresh parents</button></div>
    {#if document['x-freeman']?.import?.format === 'bruno-environment'}<p class="muted">Imported from {document['x-freeman'].import.source}. Bruno files list secret names without their values. Save the environment, then enter any enabled missing secrets before running. The original file is unchanged.</p>{/if}
    <p class="muted">Loading keeps secret references blank. Secrets are read from the OS keychain when you run. To clear a stored secret, remove its variable and save. Export always blanks secret values.</p>
  </fieldset>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="muted" role="status">{notice}</p>{/if}
</dialog>
