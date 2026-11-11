<script>
  import { lexer } from 'marked';
  let { text = '' } = $props();
  const tokens = $derived(lexer(text));
</script>

{#snippet inline(parts)}
  {#each parts ?? [] as part}
    {#if part.type === 'strong'}<strong>{@render inline(part.tokens)}</strong>
    {:else if part.type === 'em'}<em>{@render inline(part.tokens)}</em>
    {:else if part.type === 'del'}<del>{@render inline(part.tokens)}</del>
    {:else if part.type === 'codespan'}<code>{part.text}</code>
    {:else if part.type === 'br'}<br />
    {:else if part.tokens}{@render inline(part.tokens)}
    {:else}{part.text ?? part.raw ?? ''}{/if}
  {/each}
{/snippet}
{#snippet blocks(parts)}
  {#each parts as part}
    {#if part.type === 'heading'}<h4>{@render inline(part.tokens)}</h4>
    {:else if part.type === 'paragraph'}<p>{@render inline(part.tokens)}</p>
    {:else if part.type === 'text'}{#if part.tokens}{@render inline(part.tokens)}{:else}{part.text}{/if}
    {:else if part.type === 'code'}<pre><code>{part.text}</code></pre>
    {:else if part.type === 'list'}
      {#if part.ordered}<ol start={part.start || 1}>{#each part.items as item}<li>{@render blocks(item.tokens)}</li>{/each}</ol>
      {:else}<ul>{#each part.items as item}<li>{@render blocks(item.tokens)}</li>{/each}</ul>{/if}
    {:else if part.type === 'blockquote'}<blockquote>{@render blocks(part.tokens)}</blockquote>
    {:else if part.type === 'table'}<div class="chat-table"><table><thead><tr>{#each part.header as cell}<th>{@render inline(cell.tokens)}</th>{/each}</tr></thead><tbody>{#each part.rows as row}<tr>{#each row as cell}<td>{@render inline(cell.tokens)}</td>{/each}</tr>{/each}</tbody></table></div>
    {:else if part.type === 'hr'}<hr />
    {:else if part.type !== 'space'}{part.text ?? part.raw ?? ''}{/if}
  {/each}
{/snippet}

<div class="chat-markdown">{@render blocks(tokens)}</div>
