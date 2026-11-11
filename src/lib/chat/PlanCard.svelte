<script>
  import { endpoints } from '../collection.js';
  let { proposal, active = false, stale = false, disabled = false, onreview } = $props();
  const list = $derived(endpoints(proposal.snapshot));
</script>

<section class="assistant-proposal" aria-label={`Test plan: ${proposal.workflow.name}`}>
  <span class="chat-eyebrow">Proposed test · {proposal.workflow.steps.length} steps</span>
  <h3>{proposal.workflow.name}</h3>
  <ol>{#each proposal.workflow.steps as step}
    {@const endpoint = list.find((entry) => entry.item.id === step.requestId)}
    <li><span class="chat-method">{endpoint?.item.request?.method ?? 'GET'}</span> {endpoint?.item.name ?? 'Missing endpoint'}<small>{step.bindings?.length ?? 0} inputs · {step.checks?.length ?? 0} checks</small></li>
  {/each}</ol>
  {#if active}<p class="muted">Review and edit before running. No requests sent.</p><button disabled={disabled || stale} onclick={() => onreview(proposal)}>Review test plan</button>{#if stale}<p class="muted">The collection changed. Ask for an updated proposal.</p>{/if}
  {:else}<p class="muted">Earlier proposal</p>{/if}
</section>
