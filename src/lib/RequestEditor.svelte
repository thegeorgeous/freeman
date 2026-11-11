<script>
  import { onDestroy } from 'svelte';
  import { clone, editedUrl, requestObject, urlText, uid } from './collection.js';
  let { item, onchange, onpending = () => {}, onsection = () => {}, disabled = false, showName = true } = $props();
  const methodsId = uid();
  let tab = $state('Body');
  $effect(() => onsection(tab));
  let error = $state('');
  let nativeDraft = $state(null);
  let invalidUrl = $state(null);
  const request = $derived(requestObject(item));
  const authType = $derived(request.auth?.type ?? 'inherit');
  function update(patch) { onchange({ ...clone(request), ...patch }); }
  function updateUrl(raw) {
    try { update({ url: editedUrl(request.url, raw) }); invalidUrl = null; error = ''; onpending(nativeDraft !== null); }
    catch (e) { invalidUrl = raw; error = e.message; onpending(true); }
  }
  function authValue(key) { return request.auth?.[authType]?.find((p) => p.key === key)?.value ?? ''; }
  function setAuthValue(key, value) {
    const entries = clone(request.auth?.[authType] ?? []);
    const index = entries.findIndex((p) => p.key === key);
    if (index < 0) entries.push({ key, value, type: 'string' }); else entries[index].value = value;
    update({ auth: { ...request.auth, [authType]: entries } });
  }
  function setAuth(type) {
    if (type === 'inherit') { const next = clone(request); delete next.auth; onchange(next); }
    else update({ auth: { ...request.auth, type } });
  }
  function header(index, patch) { update({ header: request.header.map((h, i) => i === index ? { ...h, ...patch } : h) }); }
  function applyNative() {
    try {
      const value = JSON.parse(nativeDraft);
      if (typeof value !== 'string' && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('A request must be a URL string or an object.');
      onchange(value); nativeDraft = null; invalidUrl = null; onpending(false); error = '';
    } catch (e) { error = e.message; }
  }
  onDestroy(() => onpending(false));
</script>

<section>
  {#if showName}<label>Endpoint name <input value={item.name ?? ''} disabled={disabled || nativeDraft !== null} oninput={(e) => onchange(item.request, e.currentTarget.value)} /></label>{/if}
  <fieldset disabled={disabled || nativeDraft !== null}>
    <div class="request-line">
      <label class="verb">Method<input aria-label="HTTP method" list={methodsId} value={request.method ?? 'GET'} onchange={(e) => update({ method: e.currentTarget.value.toUpperCase() })} /></label>
      <datalist id={methodsId}>{#each ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as method}<option value={method}></option>{/each}</datalist>
      <label class="grow">URL<input aria-label="Request URL" value={invalidUrl ?? urlText(request)} onchange={(e) => updateUrl(e.currentTarget.value)} placeholder={'https://api.example.com/orders/{{orderId}}'} /></label>
    </div>
    <nav class="tabs" aria-label="Request sections">{#each ['Headers', 'Body', 'Authorization', 'Native request'] as name}<button class:active={tab === name} onclick={() => tab = name}>{name}</button>{/each}</nav>
    {#if tab === 'Headers'}
      {#if request.header === undefined || Array.isArray(request.header)}
        {#each request.header ?? [] as h, i}<div class="kv-row">
          <input type="checkbox" aria-label={`Enable header ${i + 1}`} checked={!h.disabled} onchange={(e) => header(i, { disabled: !e.currentTarget.checked })} />
          <input aria-label={`Header ${i + 1} name`} value={h.key ?? ''} placeholder="Header" oninput={(e) => header(i, { key: e.currentTarget.value })} />
          <input aria-label={`Header ${i + 1} value`} value={h.value ?? ''} placeholder="Value" oninput={(e) => header(i, { value: e.currentTarget.value })} />
          <button aria-label={`Remove header ${i + 1}`} onclick={() => update({ header: request.header.filter((_, n) => n !== i) })}>Remove</button>
        </div>{/each}
        <button onclick={() => update({ header: [...(request.header ?? []), { key: '', value: '' }] })}>+ Add header</button>
      {:else}<p class="muted">This request uses text headers. Edit them in Native request.</p>{/if}
    {:else if tab === 'Body'}
      <label>Body format<select value={request.body?.mode ?? 'none'} onchange={(e) => {
        if (e.currentTarget.value === 'none') { const next = clone(request); delete next.body; onchange(next); }
        else update({ body: { ...request.body, mode: e.currentTarget.value, raw: request.body?.raw ?? '' } });
      }}><option value="none">None</option><option value="raw">Raw text / JSON</option>{#if request.body?.mode && request.body.mode !== 'raw'}<option value={request.body.mode}>{request.body.mode}</option>{/if}</select></label>
      {#if request.body?.mode === 'raw'}<label>Request body<textarea rows="12" spellcheck="false" value={request.body.raw ?? ''} oninput={(e) => update({ body: { ...request.body, raw: e.currentTarget.value } })}></textarea></label><p class="muted">Set Content-Type in Headers when needed.</p>
      {:else if request.body?.mode}<p class="muted">Edit this format in Native request. Unsupported formats are reported before sending.</p>{/if}
    {:else if tab === 'Authorization'}
      <label>Authorization<select value={authType} onchange={(e) => setAuth(e.currentTarget.value)}><option value="inherit">Inherit from folder / collection</option><option value="noauth">No auth</option><option value="bearer">Bearer token</option><option value="basic">Basic auth</option><option value="apikey">API key</option>{#if !['inherit', 'noauth', 'bearer', 'basic', 'apikey'].includes(authType)}<option value={authType}>{authType}</option>{/if}</select></label>
      {#if authType === 'bearer'}<label>Token<input type="password" autocomplete="off" value={authValue('token')} oninput={(e) => setAuthValue('token', e.currentTarget.value)} /></label>
      {:else if authType === 'basic'}<label>Username<input value={authValue('username')} oninput={(e) => setAuthValue('username', e.currentTarget.value)} /></label><label>Password<input type="password" autocomplete="off" value={authValue('password')} oninput={(e) => setAuthValue('password', e.currentTarget.value)} /></label>
      {:else if authType === 'apikey'}<label>Key<input value={authValue('key')} oninput={(e) => setAuthValue('key', e.currentTarget.value)} /></label><label>Value<input type="password" autocomplete="off" value={authValue('value')} oninput={(e) => setAuthValue('value', e.currentTarget.value)} /></label><label>Add to<select value={authValue('in') || 'header'} onchange={(e) => setAuthValue('in', e.currentTarget.value)}><option value="header">Header</option><option value="query">Query</option></select></label>{/if}
      <p class="muted">Use variable references for credentials you do not want saved in the collection.</p>
    {/if}
  </fieldset>
  {#if tab === 'Native request'}
    <label>Native Postman request<textarea rows="18" spellcheck="false" disabled={disabled} value={nativeDraft ?? JSON.stringify(item.request, null, 2)} oninput={(e) => { nativeDraft = e.currentTarget.value; onpending(true); }}></textarea></label>
    <div class="actions"><button disabled={disabled || nativeDraft === null} onclick={applyNative}>Apply request</button><button disabled={nativeDraft === null} onclick={() => { nativeDraft = null; onpending(invalidUrl !== null); error = ''; }}>Discard draft</button></div>
    <p class="muted">Advanced fields are preserved. Apply this draft before saving or running.</p>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if invalidUrl !== null}<button onclick={() => { invalidUrl = null; error = ''; onpending(nativeDraft !== null); }}>Revert URL edit</button>{/if}
</section>
