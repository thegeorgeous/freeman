<script>
  import { onMount, onDestroy } from 'svelte';
  import { clone, uid } from './collection.js';
  import { loadAiSettings, saveAiSettings, ollamaModels, cancelRequest } from './api.js';
  let { disabled = false, onchange = () => {}, onready = () => {}, onpending = () => {}, onloading = () => {} } = $props();
  let settings = $state({ serverUrl: 'http://127.0.0.1:11434', model: '', timeoutSeconds: 120 });
  let baseline = $state('');
  let loaded = $state(false);
  let models = $state([]);
  let error = $state('');
  let notice = $state('');
  let phase = $state('');
  let requestId = $state(null);
  let disposed = false;
  const ready = $derived(loaded && !!settings.model.trim() && !!settings.serverUrl.trim() && settings.timeoutSeconds >= 1 && settings.timeoutSeconds <= 120);
  const dirty = $derived(loaded && JSON.stringify(settings) !== baseline);
  $effect(() => onchange(clone(settings)));
  $effect(() => onready(ready));
  $effect(() => onpending(dirty));
  onMount(async () => {
    try { const value = await loadAiSettings(); if (disposed) return; settings = value; baseline = JSON.stringify(value); }
    catch (e) { if (!disposed) error = String(e); }
    finally { if (!disposed) loaded = true; }
  });
  onDestroy(() => { disposed = true; if (requestId) cancelRequest(requestId).catch(() => {}); onready(false); onpending(false); });
  async function operation(name, action) {
    if (phase) return;
    phase = name; error = ''; notice = ''; onloading(true);
    try { await action(); } catch (e) { if (!disposed) error = String(e); }
    finally { requestId = null; phase = ''; if (!disposed) onloading(false); }
  }
  async function connect() {
    await operation('Connecting to Ollama', async () => {
      requestId = uid();
      const result = await ollamaModels(requestId, settings.serverUrl);
      if (disposed) return;
      models = result;
      notice = result.length ? `${result.length} models available.` : 'No models found. Add a chat model to your Ollama server, then refresh.';
    });
  }
  async function persist() {
    await operation('Saving settings', async () => {
      const value = clone(settings); await saveAiSettings(value);
      if (!disposed) { baseline = JSON.stringify(value); notice = 'AI settings saved.'; }
    });
  }
  async function cancelConnection() {
    if (!requestId) return;
    try { await cancelRequest(requestId); } catch (e) { if (!disposed) error = String(e); }
  }
</script>

<section class="settings-section" aria-labelledby="ai-settings-heading">
  <div class="section-heading"><div><h2 id="ai-settings-heading">AI provider</h2><p class="muted">Connect to the models on your Ollama server.</p></div><span class="badge">Ollama</span></div>
  <fieldset disabled={disabled || !!phase || !loaded}>
    <label for="ollama-server">Ollama server</label><div class="settings-connection"><input id="ollama-server" value={settings.serverUrl} oninput={(e) => { settings = { ...settings, serverUrl: e.currentTarget.value }; models = []; }} /><button onclick={connect}>Connect / refresh models</button></div>
    <label>Ollama model<select value={settings.model} onchange={(e) => settings = { ...settings, model: e.currentTarget.value }}><option value="">{models.length ? 'Choose a chat model' : 'Connect to load models'}</option>{#if settings.model && !models.includes(settings.model)}<option value={settings.model}>{settings.model}</option>{/if}{#each models as model}<option value={model}>{model}</option>{/each}</select></label>
    <label>AI timeout (seconds)<input class="settings-timeout" type="number" min="1" max="120" value={settings.timeoutSeconds} oninput={(e) => settings = { ...settings, timeoutSeconds: Number(e.currentTarget.value) }} /></label>
    <div class="actions"><button class="primary" disabled={!ready} onclick={persist}>Save AI settings</button>{#if dirty}<span class="muted">Unsaved changes</span>{/if}</div>
    <p class="muted">Settings apply across collections on this machine. Freeman uses existing models and never downloads one automatically.</p>
  </fieldset>
  {#if phase}<p role="status">{phase}…</p>{#if requestId}<button onclick={cancelConnection}>Cancel connection</button>{/if}{/if}
  {#if notice}<p class="muted" role="status">{notice}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</section>
