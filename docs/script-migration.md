# Convert scripts to workflows

Choose **Convert imported scripts…**, add existing endpoints in their intended execution order, name the workflow, and select **Preview script conversion**. Repeated endpoints are allowed. The preview lists every generated input/check and the original script analysis. **Apply converted workflow** adds the proposed workflow to the collection. Save the collection normally, then run or edit the workflow as usual.

Freeman never executes imported JavaScript. Acorn parses the source into a syntax tree; a bounded deterministic converter recognizes a small subset. No AI/provider, JavaScript sandbox, endpoint search, or inferred setup is involved. If any selected script has unsupported behavior, the whole conversion stays unapplied and shows diagnostics. Choose a sequence without that endpoint or handle the reported behavior explicitly. A preview built before the collection changes cannot be applied.

## Supported subset

| Script behavior | Declarative replacement |
|---|---|
| `pm.environment.set('token', pm.response.json().access_token)` | Bind `/access_token` from this occurrence's response to later steps |
| `bru.setVar('orderId', res.getBody().id)` | Bind `/id` from this occurrence's response to later steps |
| Literal writes through those setters in a pre-request script | Explicit inputs for the current and later steps |
| `pm.environment.get('key')` / `bru.getVar('key')` | Resolve the run's declared value, preserving prior-write/local-alias snapshots |
| `pm.response.code`, `res.status`, `res.getStatus()` | Numeric response status |
| `pm.response.headers.get('X-ID')`, `res.getHeader('X-ID')` | Explicit response header selector |
| `pm.response.to.have.status(201)` | Status equality check |
| `pm.expect(value).to.eql(literal)` / `.to.deep.equal(literal)` | JSON equality check on a response field |
| `.to.equal(literal)` for primitive expected values | Equality check (object identity is deliberately unsupported) |
| `.to.be.a('number')` / `.to.be.an(...)` | Response type check |
| `.to.have.property('id')` on a JSON body value | JSON Pointer existence check |

`expect(...)` and synchronous `pm.test(...)` / `test(...)` callbacks containing supported assertions are recognized. Simple local aliases, fixed property/index access, JSON literals, and negative numeric literals are supported. Dynamic property expressions, arbitrary function calls, control flow, mutation, extra HTTP calls, asynchronous callbacks, collection/global-variable APIs, request rewriting, and unsupported assertion chains are not translated. A script is limited to 64 KiB, and a sequence to 100 occurrences. Unknown syntax does not qualify as an empty or partially converted script.

Writes become workflow-local data flow, rather than persistent environment mutations. The preview makes these bindings explicit and editable. Missing captured response fields stop the workflow; the converter does not invent fallback requests. Response writes are available to later occurrences, while pre-request writes also supply the current occurrence. Repeated producer endpoints get distinct step IDs and results. Locals read before a write retain their earlier value.

## Source preservation and invalidation

Original collection/folder/request events remain present and enabled. Each generated step stores `convertedScripts` references containing the event owner, index, and exact source snapshot. The runner validates these against the current enabled events and recognizes the source again before allowing the replacement. Editing, removing, disabling, or moving a referenced source invalidates its conversion. Create a fresh preview after such changes.

This approval belongs to the generated workflow occurrence. Standalone sends and unrelated workflows still report the original scripts; converting one workflow never disables a shared folder/collection script globally. Changing a step's endpoint clears its conversion references. Other workflow edits, including editing generated bindings/checks, are deliberate editable behavior.

For Bruno imports, only script notices whose original events are fully covered by that occurrence are replaced. Other unreviewed settings/assertion/body/auth notices continue to block the workflow. Original import reports remain unchanged. Native save/reopen preserves the workflow, source snapshots, and originals together in one collection file. Standard Postman export removes Freeman workflow metadata and retains the original events.

Try the [Postman and Bruno migration examples](../examples/README.md). AI-assisted handling of unsupported scripts remains deferred; embedding a JavaScript runtime is not planned.
