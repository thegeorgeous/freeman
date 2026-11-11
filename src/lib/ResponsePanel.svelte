<script>
  let { response, title = 'Response' } = $props();
  let tab = $state('Body');
  const body = $derived.by(() => { try { return JSON.stringify(JSON.parse(response.body), null, 2); } catch { return response.body; } });
</script>
<section class="card">
  <h2>{title}</h2>
  <p><strong>{response.status}</strong> · {response.elapsedMs} ms · {response.size} bytes</p>
  {#if response.truncated}<p class="error">Response exceeds 2 MiB. Display is truncated; body extraction and checks are blocked.</p>{/if}
  {#if response.status >= 300 && response.status < 400}<p class="muted">Redirect returned without following it. Inspect Location in Headers.</p>{/if}
  <nav class="tabs" aria-label="Response sections"><button class:active={tab === 'Body'} onclick={() => tab = 'Body'}>Body</button><button class:active={tab === 'Headers'} onclick={() => tab = 'Headers'}>Headers</button></nav>
  <pre>{tab === 'Body' ? body || '(empty body)' : response.headers.map(([key, value]) => `${key}: ${value}`).join('\n')}</pre>
</section>
