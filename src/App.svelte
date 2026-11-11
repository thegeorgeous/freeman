<script>
  import { open, save, confirm } from '@tauri-apps/plugin-dialog';
  import { onMount, tick } from 'svelte';
  import { isTauri } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { importBrunoCollection, loadCollection, saveCollection, exportCollection, sendRequest, cancelRequest, resolveEnvironmentDocument } from './lib/api.js';
  import { prepareRequest } from './lib/execution.js';
  import { clone, endpoints, itemAt, newCollection, postmanExport, uid, ensureRequestIds, extension, setWorkflows, workflowsUsing } from './lib/collection.js';
  import { newWorkflow, runWorkflow, workflowIssues } from './lib/workflows.js';
  import Tree from './lib/Tree.svelte';
  import RequestEditor from './lib/RequestEditor.svelte';
  import EnvironmentEditor from './lib/EnvironmentEditor.svelte';
  import ResponsePanel from './lib/ResponsePanel.svelte';
  import WorkflowEditor from './lib/WorkflowEditor.svelte';
  import ImportReport from './lib/ImportReport.svelte';
  import { importBlockingIssues, isBrunoImport } from './lib/imports.js';
  import ScriptMigration from './lib/ScriptMigration.svelte';
  import AiPanel from './lib/AiPanel.svelte';
  import AiSettings from './lib/AiSettings.svelte';
  import { endpointAiContext, workflowAiContext } from './lib/ai-context.js';
  import publicExample from '../examples/postman/dummyjson.postman_collection.json';
  import licenseText from '../LICENSE?raw';

  let collection = $state(null);
  let collectionPath = $state(null);
  let saved = $state('');
  let selected = $state(null);
  let error = $state('');
  let notice = $state('');
  let theme = $state('dark');
  let busy = $state(false);
  let pending = $state(false);
  let environment = $state([]);
  let environmentRows = $state([]);
  let environmentDocument = $state({ name: 'Session', values: [] });
  let environmentInitial = $state({ name: 'Session', values: [] });
  let environmentDirty = $state(false);
  let environmentInvalid = $state(false);
  let running = $state(false);
  let requestId = $state(null);
  let response = $state(null);
  let responseName = $state('');
  let view = $state('endpoint');
  let workflowId = $state(null);
  let focusedStep = $state(null);
  let requestSection = $state('Body');
  let workflowResults = $state([]);
  let resultsWorkflowId = $state(null);
  let runController = null;
  let session = $state(0);
  let migrationSession = $state(0);
  let aiPanel = $state(null);
  let aiReady = $state(false);
  let aiRun = $state(null);
  let aiPlan = $state(null);
  let appTab = $state('workspace');
  let assistantOpen = $state(window.innerWidth >= 1100);
  let aiSettings = $state({ serverUrl: 'http://127.0.0.1:11434', model: '', timeoutSeconds: 120 });
  let aiSettingsDirty = $state(false);
  const workflowInfo = $derived.by(() => { try { return { workflows: extension(collection).workflows, error: '' }; } catch (e) { return { workflows: [], error: e.message }; } });
  const workflow = $derived(workflowInfo.workflows.find((w) => w.id === workflowId));
  const associations = $derived.by(() => { try { return workflowsUsing(collection, item?.id); } catch { return []; } });
  const dirty = $derived(collection !== null && JSON.stringify(collection) !== saved);
  const item = $derived(selected && collection ? itemAt(collection, selected) : null);

  onMount(() => {
    if (!isTauri()) return;
    let dispose;
    let closed = false;
    let allowClose = false;
    getCurrentWindow().onCloseRequested(async (event) => {
      if (!allowClose && busy && !running) { event.preventDefault(); error = 'Wait for the current file or environment operation to finish before closing.'; return; }
      if (!allowClose && (dirty || pending || environmentDirty || aiSettingsDirty || running)) {
        event.preventDefault();
        if (await confirm('Discard unsaved changes, cancel any active run, and close?', { title: 'Close Freeman' })) {
          if (requestId) await cancelRequest(requestId);
          await aiPanel?.cancel();
          runController?.abort();
          allowClose = true;
          await getCurrentWindow().close();
        }
      }
    }).then((fn) => { if (closed) fn(); else dispose = fn; });
    return () => { closed = true; dispose?.(); };
  });

  function toggleTheme() { theme = theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme; }
  function switchTab(event) {
    if (busy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    appTab = event.key === 'Home' ? 'workspace' : event.key === 'End' ? 'settings' : appTab === 'workspace' ? 'settings' : 'workspace';
    document.getElementById(`${appTab}-tab`)?.focus();
  }
  function openSettings() { appTab = 'settings'; document.getElementById('settings-tab')?.focus(); }
  function closeAssistant() { assistantOpen = false; document.getElementById('assistant-toggle')?.focus(); }
  async function canReplace() { return !(dirty || pending || environmentDirty) || await confirm('Discard unsaved collection and environment changes and open another collection?', { title: 'Unsaved changes' }); }
  function initialEnvironmentFor(value) {
    const base = (value.variable ?? []).find((row) => /^base_?url$/i.test(row.key ?? '') && row.enabled !== false && !row.disabled && row.value != null);
    return { name: 'Session', values: base ? [{ key: base.key, value: clone(base.value), enabled: true, type: 'default' }] : [] };
  }
  function install(value, path, imported = false) {
    appTab = 'workspace';
    collection = value; collectionPath = path; saved = imported ? '' : JSON.stringify(value);
    selected = endpoints(value)[0]?.path ?? null; pending = false; error = ''; notice = '';
    response = null;
    aiRun = null;
    aiPlan = null;
    view = 'endpoint'; workflowId = null; workflowResults = []; resultsWorkflowId = null;
    environmentInitial = initialEnvironmentFor(value); environment = clone(environmentInitial.values); environmentRows = clone(environmentInitial.values); environmentDocument = clone(environmentInitial); environmentDirty = false; environmentInvalid = false; session += 1;
  }
  async function create() { try { if (await canReplace()) install(newCollection(), null, true); } catch (e) { error = String(e); } }
  async function openPublicExample() { try { if (await canReplace()) install(clone(publicExample), null, true); } catch (e) { error = String(e); } }
  async function pickFile(bruno = false) {
    busy = true; error = '';
    try {
      if (!await canReplace()) return;
      const path = await open(bruno ? { directory: true, multiple: false } : { filters: [{ name: 'Postman / Freeman collection', extensions: ['json'] }], multiple: false });
      if (!path) return;
      const value = bruno ? await importBrunoCollection(path) : await loadCollection(path);
      install(value, bruno ? null : path, bruno);
    } catch (e) { error = String(e); } finally { busy = false; }
  }
  async function persist(as = false, exporting = false) {
    busy = true; error = ''; notice = '';
    try {
      const path = (!as && !exporting && collectionPath) || await save({ defaultPath: exporting ? 'collection.postman_collection.json' : collectionPath ?? 'collection.freeman.json', filters: [{ name: 'JSON collection', extensions: ['json'] }] });
      if (!path) return;
      if (exporting && path === collectionPath) throw new Error('Choose a different path for the Postman export so your native workflows remain intact.');
      const snapshot = clone(collection);
      if (exporting) await exportCollection(path, collectionPath, postmanExport(snapshot));
      else await saveCollection(path, snapshot);
      if (!exporting) { collectionPath = path; saved = JSON.stringify(snapshot); }
      notice = exporting ? 'Postman export saved.' : 'Collection saved.';
    } catch (e) { error = String(e); } finally { busy = false; }
  }
  function editRequest(request, name) {
    const next = clone(collection); const target = itemAt(next, selected);
    target.request = clone(request); if (name !== undefined) target.name = name;
    collection = next; notice = '';
  }
  async function select(path) {
    try {
      if (pending && !await confirm('Discard the unapplied request draft?', { title: 'Unapplied changes' })) return;
      selected = path; pending = false; error = ''; view = 'endpoint'; focusedStep = null;
    } catch (e) { error = String(e); }
  }
  function addEndpoint() {
    const next = clone(collection);
    next.item ??= [];
    next.item.push({ id: uid(), name: 'New request', request: { method: 'GET', url: '' } });
    collection = next; selected = [next.item.length - 1]; notice = '';
  }
  async function runEndpoint() {
    running = true; busy = true; error = ''; response = null;
    aiRun = null;
    requestId = uid();
    let request;
    try {
      const variables = await environmentForRun();
      request = prepareRequest(collection, selected, variables);
      responseName = item.name ?? 'Request';
      response = await sendRequest(requestId, request);
      requestId = null;
      aiRun = { id: uid(), label: `Endpoint: ${responseName}`, context: endpointAiContext(request, response) };
    } catch (e) {
      error = String(e.message ?? e);
      if (request) {
        aiRun = { id: uid(), label: `Endpoint: ${responseName}`, context: endpointAiContext(request, null, error), localFailure: error };
      }
    }
    finally { requestId = null; running = false; busy = false; }
  }
  async function cancel() {
    runController?.abort();
    await aiPanel?.cancel();
    try { if (requestId) await cancelRequest(requestId); } catch (e) { error = String(e); }
  }
  async function selectWorkflow(id, stepId = null) {
    try {
      if (pending && !await confirm('Discard unapplied editor changes?', { title: 'Unapplied changes' })) return;
      workflowId = id; view = 'workflow'; focusedStep = stepId; pending = false; error = '';
      if (stepId) { await tick(); document.getElementById(`step-${stepId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    } catch (e) { error = String(e); }
  }
  async function addWorkflow() {
    try {
      const next = ensureRequestIds(collection); const added = newWorkflow();
      collection = setWorkflows(next, [...extension(next).workflows, added]);
      await selectWorkflow(added.id);
    } catch (e) { error = e.message; }
  }
  function editWorkflow(value) {
    try { collection = setWorkflows(collection, workflowInfo.workflows.map((w) => w.id === value.id ? value : w)); }
    catch (e) { error = e.message; }
  }
  async function openConversion() {
    if (pending && !await confirm('Discard unapplied editor changes?', { title: 'Unapplied changes' })) return;
    pending = false; migrationSession += 1; view = 'migration'; error = '';
  }
  function applyConversion(value, id) { collection = value; workflowId = id; view = 'workflow'; focusedStep = null; notice = 'Converted workflow added. Original scripts remain preserved.'; }
  async function removeWorkflow() {
    try {
      if (!await confirm(`Delete workflow “${workflow.name}”? Endpoints will be kept.`, { title: 'Delete workflow' })) return;
      collection = setWorkflows(collection, workflowInfo.workflows.filter((w) => w.id !== workflowId));
      workflowId = null; view = 'endpoint'; pending = false;
    } catch (e) { error = String(e); }
  }
  async function runSelectedWorkflow() {
    running = true; busy = true; error = ''; response = null; workflowResults = []; resultsWorkflowId = workflow.id;
    aiRun = null;
    const runCollection = clone(collection), runPlan = clone(workflow);
    runController = new AbortController();
    try {
      const variables = await environmentForRun();
      workflowResults = await runWorkflow(runCollection, runPlan, variables, {
        signal: runController.signal,
        send: async (request) => { requestId = uid(); try { return await sendRequest(requestId, request); } finally { requestId = null; } },
        onprogress: (results) => workflowResults = results,
      });
      aiRun = { id: uid(), label: `Workflow: ${runPlan.name}`, context: workflowAiContext(runCollection, runPlan, workflowResults), localFailure: workflowResults.find((result) => result.status === 'failed')?.error ?? null };
    } catch (e) { error = e.message ?? String(e); }
    finally { runController = null; requestId = null; running = false; busy = false; }
  }
  async function environmentForRun() {
    if (environmentInvalid) throw new Error('Fix invalid environment values before running.');
    return await resolveEnvironmentDocument(clone(environmentDocument));
  }
  async function reviewAiPlan(proposal) {
    if (pending && !await confirm('Discard the unapplied request draft to review this test plan?', { title: 'Unapplied changes' })) return;
    if (proposal.source !== JSON.stringify(collection)) { error = 'The collection changed. Ask AI for an updated proposal.'; return; }
    aiPlan = proposal; view = 'ai-plan'; pending = false; assistantOpen = true;
  }
  async function runAiPlan() {
    if (!aiPlan || aiPlan.source !== JSON.stringify(collection)) { error = 'The collection changed. Review an updated proposal before running.'; return; }
    const snapshot = clone(aiPlan.snapshot), plan = clone(aiPlan.workflow);
    running = true; busy = true; error = ''; workflowResults = []; resultsWorkflowId = plan.id; aiRun = null;
    runController = new AbortController();
    try {
      const variables = await environmentForRun();
      workflowResults = await runWorkflow(snapshot, plan, variables, {
        signal: runController.signal,
        send: async (request) => { requestId = uid(); try { return await sendRequest(requestId, request); } finally { requestId = null; } },
        onprogress: (results) => workflowResults = results,
      });
      aiRun = { id: uid(), label: `Test plan: ${plan.name}`, context: workflowAiContext(snapshot, plan, workflowResults), localFailure: workflowResults.find((result) => result.status === 'failed')?.error ?? null };
      if (!runController.signal.aborted) await aiPanel?.explain(aiRun);
    } catch (e) { error = String(e.message ?? e); }
    finally { runController = null; requestId = null; running = false; busy = false; }
  }
  async function saveAiPlan() {
    if (!aiPlan || aiPlan.source !== JSON.stringify(collection)) { error = 'The collection changed. Ask for an updated proposal.'; return; }
    collection = setWorkflows(aiPlan.snapshot, [...extension(aiPlan.snapshot).workflows, clone(aiPlan.workflow)]);
    workflowId = aiPlan.workflow.id; view = 'workflow'; aiPlan = null;
    notice = 'Test plan added as an editable workflow. Save the collection to keep it.';
  }
  function bindingLabel(flow, binding) {
    if (binding.source === 'literal') return 'configured value';
    const step = flow.steps.find((s) => s.id === binding.stepId);
    const source = endpoints(collection).find((e) => e.item.id === step?.requestId);
    return `${step?.name || source?.item.name || 'Missing step'} · ${binding.source} ${binding.selector ?? ''}`;
  }
</script>

<svelte:head><title>Freeman</title></svelte:head>
<header class="app-header">
  <strong>Freeman</strong>
  <div class="actions">
    <button disabled={busy} onclick={create}>New</button>
    <button disabled={busy} onclick={() => pickFile()}>Open…</button>
    <button disabled={busy} onclick={openPublicExample}>Public example</button>
    <button disabled={busy} onclick={() => pickFile(true)}>Import Bruno…</button>
    <button disabled={busy || !collection || pending} onclick={() => persist()}>Save{dirty ? ' *' : ''}</button>
    <button disabled={busy || !collection || pending} onclick={() => persist(true)}>Save as…</button>
    <button disabled={busy || !collection || pending} onclick={() => persist(true, true)}>Export Postman…</button>
  </div>
</header>
<div class="app-tabs">
  <div class="primary-tabs" role="tablist" aria-label="Application" tabindex="-1" onkeydown={switchTab}>
    <button role="tab" id="workspace-tab" tabindex={appTab === 'workspace' ? 0 : -1} aria-selected={appTab === 'workspace'} aria-controls="workspace-page" class:active={appTab === 'workspace'} disabled={busy} onclick={() => appTab = 'workspace'}>Workspace</button>
    <button role="tab" id="settings-tab" tabindex={appTab === 'settings' ? 0 : -1} aria-selected={appTab === 'settings'} aria-controls="settings-page" class:active={appTab === 'settings'} disabled={busy} onclick={() => appTab = 'settings'}>Settings{aiSettingsDirty ? ' ·' : ''}</button>
  </div>
  <button id="assistant-toggle" class="assistant-toggle" disabled={busy && appTab === 'settings'} aria-label="Toggle AI sidebar" aria-expanded={assistantOpen && appTab === 'workspace'} aria-controls="ai-sidebar" onclick={() => { if (appTab !== 'workspace') { appTab = 'workspace'; assistantOpen = true; } else assistantOpen = !assistantOpen; }}>AI assistant</button>
</div>
{#if error}<p class="banner error" role="alert">{error}</p>{/if}
{#if notice}<p class="banner muted" role="status">{notice}</p>{/if}
<div class="app-content" class:has-assistant={assistantOpen && appTab === 'workspace'}>
<div id="workspace-page" class="workspace-surface" role="tabpanel" aria-labelledby="workspace-tab" hidden={appTab !== 'workspace'}>
{#if collection}
  <div class="workspace">
    <aside class="collection-nav" aria-label="Collection navigation">
      <label>Collection<input value={collection.info.name} disabled={busy} oninput={(e) => { const next = clone(collection); next.info.name = e.currentTarget.value; collection = next; }} /></label>
      <p class="muted path">{collectionPath ?? 'Not saved yet'}{dirty ? ' • Unsaved' : ''}</p>
      {#key session}<EnvironmentEditor rows={environmentRows} initialDocument={environmentInitial} onchange={(value) => environmentRows = value} ondocument={(value) => environmentDocument = value} oneffective={(value) => environment = value} onloading={(value) => busy = value} onpending={(value) => environmentDirty = value} oninvalid={(value) => environmentInvalid = value} disabled={busy} bruno={isBrunoImport(collection)} />{/key}
      <h2>Endpoints</h2>
      <button disabled={busy || pending} onclick={addEndpoint}>+ Add endpoint</button>
      <Tree items={collection.item ?? []} selected={selected?.join('.') ?? ''} onselect={select} disabled={busy} />
      <h2>Workflows</h2>
      <button disabled={busy || pending || !!workflowInfo.error} onclick={addWorkflow}>+ Create workflow</button>
      <button disabled={busy || !!workflowInfo.error} onclick={openConversion}>Convert imported scripts…</button>
      {#each workflowInfo.workflows as flow}<button class="workflow-link" class:active={view === 'workflow' && workflowId === flow.id} disabled={busy} onclick={() => selectWorkflow(flow.id)}>{flow.name || 'Unnamed workflow'} <span class="badge">{flow.steps.length}</span></button>{/each}
      {#if workflowInfo.error}<p class="error">{workflowInfo.error}</p>{/if}
    </aside>
    <main class="request-workspace">
      <ImportReport {collection} onchange={(value) => collection = value} disabled={busy} />
      {#if view === 'migration'}
        {#key migrationSession}<ScriptMigration {collection} onapply={applyConversion} disabled={busy} />{/key}
      {:else if view === 'ai-plan' && aiPlan}
        <h1>Review test plan</h1><p class="muted">No requests have been sent for this proposal. Check the endpoints, inputs and expectations below. Running uses the active environment shown in the sidebar.</p>
        {#if aiPlan.source !== JSON.stringify(collection)}<p class="error">The collection changed. Ask AI for an updated proposal.</p>{/if}
        <div class="actions"><button class="primary" disabled={busy || pending || environmentInvalid || aiPlan.source !== JSON.stringify(collection) || workflowIssues(aiPlan.snapshot, aiPlan.workflow, environment).length > 0} onclick={runAiPlan}>Run reviewed test plan</button><button disabled={busy || pending || aiPlan.source !== JSON.stringify(collection)} onclick={saveAiPlan}>Save as workflow</button></div>
        {#key aiPlan.workflow.id}<WorkflowEditor collection={aiPlan.snapshot} workflow={aiPlan.workflow} {environment} results={resultsWorkflowId === aiPlan.workflow.id ? workflowResults : []} onchange={(workflow) => aiPlan = { ...aiPlan, workflow }} onopenendpoint={select} onpending={(value) => pending = value} disabled={busy} />{/key}
      {:else if view === 'workflow' && workflow}
        <div class="actions"><h1 class="grow">Workflow</h1><button class="primary" disabled={busy || pending || environmentInvalid || workflowIssues(collection, workflow, environment).length > 0} onclick={runSelectedWorkflow}>Run workflow</button><button disabled={busy || pending} onclick={removeWorkflow}>Delete workflow</button></div>
        {#key workflowId}<WorkflowEditor {collection} {workflow} {environment} results={resultsWorkflowId === workflowId ? workflowResults : []} {focusedStep} onchange={editWorkflow} onopenendpoint={select} onpending={(value) => pending = value} disabled={busy} />{/key}
      {:else if item}
        {#key selected.join('.')}<RequestEditor {item} onchange={editRequest} onsection={(value) => requestSection = value} onpending={(value) => pending = value} disabled={busy} />{/key}
        {#each importBlockingIssues(collection, selected) as issue}<p class="error">{issue}</p>{/each}
        <div class="actions"><button class="primary" disabled={busy || pending || environmentInvalid || importBlockingIssues(collection, selected).length > 0} onclick={runEndpoint}>Send request</button></div>
        <section class="card"><h2>Used in {associations.length} workflows</h2>
          {#if !associations.length}<p class="muted">Add this endpoint to a workflow to declare its inputs and preceding steps.</p>{/if}
          {#each associations as association}
            <h3>{association.workflow.name}</h3>
            {#each association.occurrences as occurrence}
              <button disabled={busy} onclick={() => selectWorkflow(association.workflow.id, occurrence.id)}>Open workflow · step {association.workflow.steps.findIndex((s) => s.id === occurrence.id) + 1}{occurrence.name ? ` · ${occurrence.name}` : ''}</button>
              <ul class="muted">{#each occurrence.bindings ?? [] as binding}<li>{binding.name} ← {bindingLabel(association.workflow, binding)}</li>{/each}</ul>
            {/each}
          {/each}
        </section>
      {:else}<p class="empty">Add an endpoint or select one from the collection.</p>{/if}
      {#if running}<p role="status">Running the selected request or workflow…</p><button onclick={cancel}>Cancel run</button>{/if}
      {#if response}<ResponsePanel {response} title={`Last response · ${responseName}`} />{/if}
      {#if ((view === 'workflow' && resultsWorkflowId === workflowId) || (view === 'ai-plan' && resultsWorkflowId === aiPlan?.workflow.id)) && workflowResults.length}
        <section><h2>Last workflow run</h2><p class="muted">Results describe the request snapshot used for that run.</p>
          {#each workflowResults as result}<article class="card"><h3>{result.name} · {result.status}</h3>{#if result.error}<p class="error">{result.error}</p>{/if}{#each result.checks as check}<p class:error={!check.passed}>{check.source} {check.selector ?? ''} · {check.message}</p>{/each}{#if result.response}<details><summary>Inspect response</summary><ResponsePanel response={result.response} /></details>{/if}</article>{/each}
        </section>
      {/if}
    </main>
  </div>
{:else}
  <main class="welcome"><h1>Freeman</h1><p class="muted">Your endpoints and workflows, together.</p><p>Try a real public API with no local server, account, or environment setup.</p><button class="primary" onclick={openPublicExample}>Open runnable public example</button><p class="muted">Uses DummyJSON over the internet. Start with Service health or Get product; both are read-only.</p><p>Create a collection, open an existing one, or import a Bruno directory.</p><button onclick={create}>Create collection</button></main>
{/if}
</div>
<div id="settings-page" class="settings-page" role="tabpanel" aria-labelledby="settings-tab" hidden={appTab !== 'settings'}>
  <main class="settings-inner"><h1>Settings</h1><p class="muted">Preferences shared across all your collections.</p>
    <section class="settings-section"><h2>Appearance</h2><label>Theme<select value={theme} onchange={(event) => { if (event.currentTarget.value !== theme) toggleTheme(); }}><option value="dark">Dark</option><option value="light">Light</option></select></label></section>
    <AiSettings disabled={busy} onchange={(value) => aiSettings = value} onready={(value) => aiReady = value} onpending={(value) => aiSettingsDirty = value} onloading={(value) => busy = value} />
    <section class="settings-section"><h2>License</h2><p>Copyright © 2026 Freeman contributors. AGPL-3.0-or-later. This software comes without warranty. You may share and modify it under the license terms.</p><details><summary>View AGPL license</summary><pre>{licenseText}</pre></details></section>
  </main>
</div>
<aside id="ai-sidebar" class="ai-sidebar" aria-label="AI assistant" hidden={appTab !== 'workspace' || !assistantOpen}>
  <AiPanel bind:this={aiPanel} {collection} {session} {environment} workspace={{ view, section: view === 'endpoint' ? requestSection : 'Workflow', environment: environmentDocument.name, unappliedDraft: pending }} selected={view === 'endpoint' ? selected : null} workflowId={view === 'workflow' ? workflowId : null} run={aiRun} settings={aiSettings} ready={aiReady} disabled={busy} onproposal={reviewAiPlan} onconfigure={openSettings} onclose={closeAssistant} onloading={(value) => busy = value} />
</aside>
</div>
