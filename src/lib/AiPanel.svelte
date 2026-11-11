<script>
  import { onDestroy, tick } from 'svelte';
  import { clone, uid, ensureRequestIds } from './collection.js';
  import { chatCatalog, normalizeAiPlan } from './ai-chat.js';
  import { explainAiRun, chatAi, cancelRequest } from './api.js';
  import MessageText from './chat/MessageText.svelte';
  import PlanCard from './chat/PlanCard.svelte';
  import ContextPanel from './chat/ContextPanel.svelte';

  let { collection = null, session = 0, selected = null, workflowId = null, environment = [], workspace = {}, run = null, settings, ready = false, disabled = false, onproposal = () => {}, onconfigure = () => {}, onclose = () => {}, onloading = () => {} } = $props();
  let error = $state(''), phase = $state(''), question = $state('');
  let messages = $state([]), proposal = $state(null), requestId = $state(null);
  let failed = $state(false), follow = $state(true);
  let cancelled = false, disposed = false, content;
  const context = $derived.by(() => {
    if (!collection) return { catalog: null, error: '' };
    try { return { catalog: chatCatalog(collection, selected, workflowId, environment, workspace), error: '' }; }
    catch (e) { return { catalog: null, error: String(e.message ?? e) }; }
  });
  const focus = $derived(context.catalog?.endpoints.find((entry) => entry.endpoint === context.catalog.selectedEndpoint));
  const focusWorkflow = $derived(context.catalog?.workflows.find((entry) => entry.workflow === context.catalog.selectedWorkflow));
  const focusLabel = $derived(focus ? `${focus.method} ${focus.name} · ${workspace.section ?? 'Body'}` : focusWorkflow?.name ?? (workspace.view === 'ai-plan' ? 'Test plan review' : 'Collection'));
  const workflowSuggestion = $derived(focusWorkflow ? `Test the ${focusWorkflow.name} workflow` : context.catalog?.workflows.length ? `Test the ${context.catalog.workflows[0].name} workflow` : 'Suggest a test workflow using available endpoints');
  const suggestions = $derived(focus ? [workflowSuggestion, 'Explain this request', 'Which variables does this request need?', 'Propose a test for this endpoint'] : [workflowSuggestion, 'Summarize the available endpoints', 'Propose a test for this collection']);
  $effect(() => { session; messages = []; proposal = null; question = ''; error = ''; failed = false; });
  $effect(() => { const active = messages.length || phase; if (follow) tick().then(() => { if (content) content.scrollTop = active ? content.scrollHeight : 0; }); });
  onDestroy(() => { disposed = true; if (requestId) cancelRequest(requestId).catch(() => {}); });
  async function operation(name, action) {
    if (phase) return;
    phase = name; error = ''; cancelled = false; onloading(true);
    try { await action(); } catch (e) { if (!disposed) error = String(e.message ?? e); }
    finally { requestId = null; phase = ''; if (!disposed) onloading(false); }
  }
  export async function cancel() {
    cancelled = true;
    if (requestId) { try { await cancelRequest(requestId); } catch (e) { if (!disposed) error = String(e); } }
  }
  export async function explain(recorded = run) {
    if (!recorded || !ready) return;
    const snapshot = clone(recorded), connection = clone(settings);
    await operation('Reading recorded results', async () => {
      requestId = uid();
      const text = await explainAiRun(requestId, connection, snapshot.context, 'Explain the recorded outcome and any failed checks or blocked steps.');
      if (!disposed && !cancelled) messages = [...messages, { id: uid(), role: 'assistant', content: text, display: text, runId: snapshot.id }];
    });
  }
  async function send(retry = false) {
    if ((!retry && !question.trim()) || !collection || !ready || phase || disabled || context.error) return;
    const text = retry ? messages.at(-1)?.display : question.trim();
    if (!text) return;
    const source = JSON.stringify(collection), snapshot = ensureRequestIds(collection), conversation = session;
    const catalog = chatCatalog(snapshot, selected, workflowId, environment, workspace);
    if (retry) messages = messages.slice(0, -1);
    messages = [...messages, { id: uid(), role: 'user', content: text, display: text, focus: focusLabel }];
    if (!retry) question = '';
    proposal = null; failed = false; follow = true;
    await operation('Thinking', async () => {
      requestId = uid();
      const reply = await chatAi(requestId, clone(settings), catalog, messages.slice(-12).map(({ role, content }) => ({ role, content })), run ? clone(run.context) : null);
      if (disposed || cancelled || conversation !== session) return;
      let plan = null;
      if (reply.plan) plan = { id: uid(), workflow: normalizeAiPlan(snapshot, reply.plan, environment), snapshot, source };
      messages = [...messages, { id: uid(), role: 'assistant', content: JSON.stringify(reply), display: reply.message, plan }];
      proposal = plan;
    });
    failed = !!error && messages.at(-1)?.role === 'user';
  }
  function chooseSuggestion(text) { question = text; document.getElementById('ai-question')?.focus(); }
  function composerKey(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send().catch((e) => error = String(e)); }
  }
  function newChat() { messages = []; proposal = null; question = ''; error = ''; failed = false; follow = true; }
</script>

<section class="assistant-panel">
  <header class="assistant-heading">
    <div><h2>Assistant</h2><span class="muted">{ready ? settings.model : 'Ollama · Not connected'}</span></div>
    <div class="actions"><button class="quiet" disabled={disabled || !!phase || !messages.length} aria-label="New AI chat" onclick={newChat}>New</button><button class="quiet" disabled={disabled} onclick={onconfigure} aria-label="AI settings">Settings</button><button class="quiet" onclick={onclose} aria-label="Close AI sidebar">×</button></div>
  </header>
  <ContextPanel catalog={context.catalog} error={context.error} />
  <div class="assistant-content" role="log" aria-label="AI conversation" aria-live="polite" bind:this={content} onscroll={() => follow = content.scrollHeight - content.scrollTop - content.clientHeight < 80}>
    {#if !ready}<div class="assistant-empty"><h3>Connect your model</h3><p>Choose an Ollama model in Settings to start planning API tests.</p><button disabled={disabled} onclick={onconfigure}>Configure AI</button></div>
    {:else if !messages.length}<div class="assistant-empty"><span class="chat-eyebrow">Your API workspace, in context</span><h3>What would you like to test?</h3><p>{focus ? `Ask about ${focus.name}, or any endpoint in this collection.` : 'Ask about the endpoints or workflows in this collection.'}</p><div class="chat-suggestions">{#each suggestions as suggestion}<button disabled={disabled || !collection || !!context.error} onclick={() => chooseSuggestion(suggestion)}>{suggestion}<span aria-hidden="true">↗</span></button>{/each}</div></div>{/if}
    {#each messages as message (message.id)}
      <article class="assistant-message" class:user-message={message.role === 'user'}>
        <h3>{message.role === 'user' ? 'You' : 'Assistant'}</h3>
        {#if message.focus}<span class="chat-message-focus">{message.focus}</span>{/if}
        {#if message.role === 'user'}<p class="chat-user-text">{message.display}</p>{:else}<MessageText text={message.display} />{/if}
        {#if message.plan}<PlanCard proposal={message.plan} active={proposal?.id === message.plan.id} stale={message.plan.source !== JSON.stringify(collection)} disabled={disabled || !!phase} onreview={(value) => onproposal(clone(value))} />{/if}
      </article>
    {/each}
    {#if phase}<div class="chat-pending" role="status"><span class="chat-pulse" aria-hidden="true"></span>{phase}…</div>{/if}
    {#if error}<div class="chat-error"><p class="error" role="alert">{error}</p>{#if failed}<button disabled={disabled || !!phase} onclick={() => send(true)}>Retry message</button>{/if}</div>{/if}
    {#if run}{#if run.localFailure}<p class="chat-local-failure" role="status"><strong>First run error (local):</strong> {run.localFailure}</p>{/if}<details class="assistant-context"><summary>Last run · Inspect AI context</summary><pre>{JSON.stringify(run.context, null, 2)}</pre><button disabled={disabled || !!phase || !ready} onclick={() => explain()}>Explain last run</button></details>{/if}
  </div>
  {#if !follow && messages.length}<button class="chat-jump quiet" onclick={() => { follow = true; content.scrollTop = content.scrollHeight; }}>Latest messages ↓</button>{/if}
  <form class="assistant-composer" onsubmit={(event) => { event.preventDefault(); send().catch((e) => error = String(e)); }}>
    <label class="sr-only" for="ai-question">Message AI</label>
    <textarea id="ai-question" rows="3" placeholder={focus ? `Ask about ${focus.name}…` : 'Ask about your collection…'} disabled={(disabled && !phase) || !ready || !collection} maxlength="2000" bind:value={question} onkeydown={composerKey}></textarea>
    <div class="chat-composer-actions"><span class="muted">Enter to send · Shift+Enter for a new line</span>{#if phase && requestId}<button type="button" onclick={cancel}>Cancel AI</button>{:else}<button class="primary" type="submit" disabled={disabled || !ready || !collection || !question.trim() || !!context.error} aria-label="Send message">Send <span aria-hidden="true">↑</span></button>{/if}</div>
    <p class="muted">API structure and variable context included. Values and credentials stay local.</p>
  </form>
</section>
