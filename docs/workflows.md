# Collection-owned workflow format

The collection is the unit of sharing and persistence. Standard Postman fields retain their existing meaning. Freeman stores workflows in the top-level `x-freeman` object:

```json
{
  "info": {
    "name": "Orders",
    "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
  },
  "item": [
    {"id": "create-order", "name": "Create order", "request": {"method": "POST", "url": "{{baseUrl}}/orders"}},
    {"id": "get-order", "name": "Get order", "request": {"method": "GET", "url": "{{baseUrl}}/orders/{{orderId}}"}}
  ],
  "x-freeman": {
    "version": 1,
    "workflows": [{
      "id": "create-and-get",
      "name": "Create and retrieve order",
      "steps": [{
        "id": "create",
        "requestId": "create-order",
        "bindings": [],
        "checks": [{"id": "created", "source": "status", "operator": "equals", "expected": 201}]
      }, {
        "id": "get",
        "requestId": "get-order",
        "bindings": [{"id": "order-id", "name": "orderId", "stepId": "create", "source": "body", "selector": "/id"}],
        "checks": [{"id": "same-order", "source": "body", "selector": "/id", "operator": "equals", "expected": "{{orderId}}"}]
      }]
    }]
  }
}
```

Supply `baseUrl` through a collection variable or the session environment before running this example.

## References and bindings

- Workflow IDs are unique within the collection. Step IDs are unique within their workflow. Endpoints use their native Postman item `id`; adding workflows assigns missing IDs without replacing existing ones.
- A repeated endpoint has separate step occurrences, inputs, overrides, checks, and results. Step references never depend on the endpoint's display name or list position.
- Bindings are local to the consuming step. An output is referenced by its producer step ID, response source, and selector. Only earlier steps can supply response values in the initial ordered runner.
- `source: "body"` uses JSON Pointer, for example `/orders/0/id`. Escape `/` as `~1` and `~` as `~0`; an empty pointer selects the complete JSON body.
- `source: "header"` uses a case-insensitive header name. `source: "status"` selects the numeric status code.
- `source: "literal"` uses the binding's `value` field instead of a producer. It can be a JSON value or a `{{variable}}` reference to an environment/collection value.
- Exact variable references preserve their JSON type. Embedded references become text. JSON request bodies are resolved structurally when they parse as JSON, so a response integer can be passed as an integer.
- Arrays require an explicit index. Freeman never guesses which returned resource the user intended.

Step inputs take priority over all defaults. For Postman and ordinary Freeman collections, session environment values override the closest folder/collection defaults. Bruno imports preserve their source precedence: request > closest folder > outer folders > session environment > collection. Inputs do not update another step's scope or saved environment values.

## Overrides and checks

Optional step `overrides` contain changed request fields: `method`, `url`, `header`, `body`, or `auth`. Unchanged fields continue to use the shared endpoint. `null` removes an optional body or selects inherited authorization. Unknown request fields remain on the shared endpoint.

Checks use `equals`, `exists`, or `type`. Equality compares JSON values, ignoring object key order. Type accepts `string`, `number`, `boolean`, `object`, `array`, or `null`. Expected equality values can reference the step's inputs or environment values.

Without an explicit status equality check, non-2xx responses fail the step. Declare the expected status for intentional negative tests such as 401 or 404. A successful step without declared checks is shown as **completed**, rather than claiming test assertions passed.

## Runs and failure handling

The runner validates references, binding order, required inputs, selectors, supported request formats, and checks before starting. Unreviewed import notices affecting any referenced endpoint block the entire workflow before its first request; other workflows remain usable. It executes a frozen snapshot of the selected workflow and environment. Each declared occurrence runs once; there is no inferred setup, caching, retry, branching, or deduplication. There is a limit of 100 steps per run.

A missing required field, failed response check, unexpected HTTP error, or transport failure stops the sequence and marks later steps blocked. Cancellation aborts the active HTTP operation and marks subsequent steps cancelled. Truncated response bodies are not used for extraction or body checks.

Workflow membership is derived from collection step references; it is not separately persisted on endpoints. A membership entry opens its particular step. Running a workflow starts from its declared beginning. Sending an endpoint alone uses supplied inputs and does not choose an inbound workflow.

## Preservation and exports

Native load/save validates the basic Postman model while preserving the JSON representation, including unknown fields, nulls, empty arrays, extension metadata, and scripts. Supported workflow versions can be edited. Unsupported versions or malformed extension structures remain preserved, while workflow editing and execution are blocked with an explanation.

Postman export removes the top-level `x-freeman` extension from a copy. It cannot replace the open native collection, including through a filesystem path alias. Native request IDs and standard script data remain. Workflow execution compatibility with other clients is not implied; an export mapping into scripts is outside this milestone.

Only version 1 is implemented. Named environments and OS keychain references are supported; see [environment behavior](environments.md). Recognized imported scripts can be previewed and replaced by workflow bindings/checks, with per-occurrence exact-source references in `convertedScripts`; see [script migration](script-migration.md). [Ollama integration](ai.md) runs the selected declared workflow through this same host runner and explains its bounded recorded results afterward. AI does not modify steps or determine pass/fail. Loops, cleanup, sub-workflows, and conversion of arbitrary scripts remain deferred. A JavaScript execution engine is not planned.
