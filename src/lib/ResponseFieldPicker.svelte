<script>
  import { uid } from './collection.js';
  let { source, selector = '', sample = null, onchange, disabled = false } = $props();
  const id = uid();
  const fields = $derived.by(() => {
    if (!sample) return [];
    if (source === 'header') return (sample.headers ?? []).map(([key]) => key);
    if (source !== 'body' || sample.truncated) return [];
    try {
      const paths = [''];
      function visit(value, prefix, depth = 0) {
        if (value === null || typeof value !== 'object' || depth > 12) return;
        for (const [key, child] of Object.entries(value)) {
          if (paths.length >= 200) return;
          const path = `${prefix}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
          paths.push(path); visit(child, path, depth + 1);
        }
      }
      visit(JSON.parse(sample.body), ''); return paths;
    } catch { return []; }
  });
</script>
<div class="field-picker">
  <label>Response source<select value={source} {disabled} onchange={(e) => onchange({ source: e.currentTarget.value, selector: '' })}><option value="body">JSON body</option><option value="header">Header</option><option value="status">Status</option></select></label>
  {#if source !== 'status'}<label>{source === 'body' ? 'Field (JSON Pointer; blank selects the whole body)' : 'Header name'}<input list={id} value={selector} {disabled} placeholder={source === 'body' ? '/data/id' : 'X-Resource-ID'} oninput={(e) => onchange({ selector: e.currentTarget.value })} /></label><datalist {id}>{#each fields as field}<option value={field}>{field || '(whole body)'}</option>{/each}</datalist>{/if}
</div>
