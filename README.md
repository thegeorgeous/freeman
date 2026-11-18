# Freeman

Freeman — a free Postman. A desktop API client built with Rust, Tauri 2, and Svelte 5.

Freeman is licensed under the [GNU Affero General Public License, version 3 or later](LICENSE). If you distribute a covered modified version or let users interact with a modified version over a network, you must offer its corresponding source under the license terms. Commercial use is allowed; closed-source distribution of a covered derivative is not. Independent services and other software are not automatically covered. Third-party dependencies retain their own licenses.

A Freeman collection keeps endpoints and declarative workflows together in one JSON file. The request model follows Postman Collection v2.1; a versioned `x-freeman` extension stores workflows. Every endpoint remains editable and runnable independently.

## Use it

Requires Bun 1.3.12 or newer, Rust, and the Tauri development prerequisites for your OS.

```sh
bun install --frozen-lockfile
bun run tauri dev
```

Create a collection or open an existing Postman/Freeman collection. Select an endpoint to edit its method, URL, headers, raw body, and authorization. The Native request tab exposes other Postman fields without dropping unknown metadata. Apply native drafts before saving or running.

Save and Save as keep the complete native collection. Export Postman writes a separate file without `x-freeman`; it cannot overwrite the open native collection. Other clients are not expected to execute Freeman workflows or preserve their metadata.

## Workflows

1. Create a named workflow.
2. Add existing endpoints as ordered steps.
3. Add step inputs, selecting a response field from an earlier step or declaring a literal/environment value.
4. Reference those input names in requests with `{{variable}}`.
5. Add response checks, then run the workflow.

Each endpoint's **Used in X workflows** section lists its workflow occurrences and incoming bindings. Select an association to open the corresponding step. The same endpoint can appear in several workflows or multiple times in one workflow. Shared request edits affect every referencing step; step overrides apply only to that occurrence.

Workflows execute exactly the declared sequence. Inputs and response values are isolated between runs. Missing fields, invalid bindings, failed requests/checks, and cancellation stop subsequent steps. No endpoint discovery, implicit retries, caching, or JavaScript is involved.

See [the workflow format](docs/workflows.md) for persistence and execution details.

## Try the order example

For a real API requiring no local server, choose **Open runnable public example** on Freeman’s welcome screen. It loads [the DummyJSON Postman collection](examples/postman/dummyjson.postman_collection.json). Freeman copies the collection’s `baseUrl` or `base_url` value into the active session environment when loading any collection, so the target URL is visible and editable before a run. DummyJSON’s read-only product, search, user, and todo requests use `https://dummyjson.com`; internet access is required. You can send **Service health** immediately or ask AI to propose a test, review it, and run it explicitly. The order examples below are local fixtures and require `bun run demo`. See [examples/README.md](examples/README.md) for their setup.

```sh
bun run demo
```

Leave that local API running, launch Freeman, and open `tests/fixtures/orders.freeman.json`. It contains two workflows reaching the same Get order endpoint:

- Login → Create order → Get order
- Login → List orders → Get order

Both capture the login token and bind an order ID from their respective producer responses. The demo API binds only to `127.0.0.1:3001` and stores data in memory.

## Environments and execution

Select an environment above the endpoint list in the sidebar. Open **Manage environments** for the full editor, imports, secrets, and inheritance. Save named environments and select them across collections on this machine. Mark credentials as Secret to store their values in the OS keychain; saved JSON contains blank values and local references. Stored secrets resolve only for explicit runs and stay blank in the editor. Export leaves designated secrets blank. Session-only values are still available. See [environments and secrets](docs/environments.md) for switching, imports, exports, and failure behavior.

Load Postman JSON or Bruno `.bru` environments through **Load environment…**. Numeric, boolean, and JSON values keep their types when edited and saved. Bruno secret-name declarations become blank placeholders: enter enabled secrets before running, or keep disabled secrets unfilled. See the [Bruno environment example](examples/bruno/orders/environments/local.bru).

Environments can inherit from a saved parent, including chains. Inherited values show their source and support local overrides. Saved parent edits apply to children; each run resolves a fresh snapshot. Bruno `extends` declarations require explicit linking to a saved parent. See [linked environments](docs/environments.md#linked-parents-and-overrides) and the [inheritance example](examples/environments/inheritance).

Environment variables override collection/folder defaults in Postman and ordinary Freeman collections. Bruno imports retain request > folder > environment > collection precedence. Explicit workflow inputs take priority in either case.

The runner supports HTTP/HTTPS, inherited noauth/bearer/basic/API-key authorization, enabled headers/query values, raw and URL-encoded bodies, and JSON Pointer response extraction. Requests have a 30-second timeout and capture at most 2 MiB of response data. Redirects are returned for inspection. Cancel stops the active request and prevents subsequent workflow steps.

Imported collection scripts are preserved but not executed. Requests with enabled scripts are blocked with an explanation. Unsupported auth/body formats are also reported rather than silently changed. Bruno imports map scope auth, variables, headers, and declared ordering, and retain original sources with visible conversion notices. Unsupported imported behavior blocks affected requests and workflows until its notice is reviewed and handled; review decisions are saved in the collection. See [import compatibility](docs/imports.md) for supported formats and remaining gaps.

Chat with Ollama in the right **AI assistant** sidebar to plan tests for an endpoint, several endpoints, or an existing workflow. Sending a message never runs API requests. Choose **Review test plan**, edit its inputs and checks, then explicitly **Run reviewed test plan** or **Save as workflow**. Configure the model in the shared **Settings → AI provider** tab. Manual runs remain available without AI. See [Ollama setup and context limits](docs/ai.md).

## Replace imported scripts

Use **Convert imported scripts…** to choose an explicit request sequence, preview recognized script behavior as workflow inputs/checks, and apply it as an editable workflow. Original scripts remain preserved. Unsupported or changed scripts stay blocked; no JavaScript engine is embedded. See [script migration](docs/script-migration.md) and the [runnable examples](examples/README.md).

## Validation

```sh
bun run test
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
bun run test:ui
bun run test:integration
```

Unit tests cover collection preservation, variable/auth resolution, bindings, checks, workflow isolation, and failure behavior. Rust integration tests use a real local HTTP server. The integration command executes both order workflows and a negative auth check against the demo API over HTTP. Browser tests use the installed Google Chrome and simulate native IPC to exercise the frontend's creation, editing, execution, export, and cancellation flows. No browser download is required when Chrome is installed.

The browser suite starts its own Vite server on port 5178. The desktop app can be built with `bun run tauri build`.

GitHub Actions runs these checks on pushes and pull requests; the workflow can also be started manually from the Actions tab.
