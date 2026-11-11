# Example collections

## Public DummyJSON API — no local setup

Choose **Open runnable public example** on Freeman's welcome screen, or open [postman/dummyjson.postman_collection.json](postman/dummyjson.postman_collection.json) manually. Freeman fills the active session environment's `baseUrl` from the collection, and collection defaults supply sample IDs. No local server, account, API key, or environment import is needed. Internet access is required. Inspect **Manage environments** to see or edit the target, then open **Service health** and click **Send request** to verify connectivity before asking AI for a multi-step test.

Try **Service health**, **List products**, **Get product**, **Search products**, **List product categories**, **Get user**, and **List todos**. These read-only requests should return 200. **Simulate adding a product** returns a simulated creation response; DummyJSON does not persist it, so its new ID cannot be fetched later.

For AI testing, configure Ollama in Settings and ask: “Test Get product with productId 1, then Search products with search phone. Check that both return 200.” Review the proposed steps and inputs, then explicitly run the plan. You can save it as a collection workflow.

An optional live check sends only the seven GET requests through the collection's prepared URLs:

```sh
bun tests/support/check-dummyjson.mjs
```

## Local demo API

Start the demo API in one terminal:

```sh
bun run demo
```

Start Freeman in another:

```sh
bun run tauri dev
```

The API listens on `http://127.0.0.1:3001`. Restarting it resets all data. Order `1` exists on startup, so Get order works immediately after the environment is configured.

## Postman collection

With `bun run demo` still running, click **Open…** and choose [postman/orders.postman_collection.json](postman/orders.postman_collection.json). Its collection defaults point to `http://127.0.0.1:3001`; this collection cannot connect until the local demo API is running. It uses standard Postman v2.1 fields and contains no scripts or Freeman extensions.

## Bruno collection

Click **Import Bruno…** and select the directory [bruno/orders](bruno/orders), which contains `bruno.json`, scope files, and the `.bru` requests. Collection variables provide defaults, so requests work immediately. To override them, open **Manage environments** above the endpoint list, click **Load environment…**, and choose [local.postman_environment.json](local.postman_environment.json).

The shared environment supplies `baseUrl`, `token`, and `orderId`. It can also be loaded after opening the Postman example. Freeman clears session values when you switch collections, so load it again if you want to override the defaults after another import.

The Bruno example uses collection bearer auth inherited through the Orders folder. Login and Unauthorized order explicitly select no auth. Import maps these declarations, scoped variables, and sequence numbers; scope files do not become endpoints. The original sources and conversion notices remain available in the collection view after saving and reopening.

The `private-drafts` directory tests the collection's `ignore` list. Its **Ignored draft** request should appear neither in the endpoint list nor in the source archive. The five runnable requests remain available. Ignore entries use literal paths relative to the collection root; see [import compatibility](../docs/imports.md).

## Requests to try

| Request | Expected result |
|---|---|
| Login | 200 with `access_token: "demo-token"` |
| Create order | 201 with a new numeric `id` and the supplied product/quantity |
| List orders | 200 with an array of orders |
| Get order | 200 for the configured `orderId` (initially `1`) |
| Unauthorized order | 401 because no Authorization header is sent |

To retrieve a newly created order, copy its response `id` into the session `orderId` variable. To test missing data, set `orderId` to `99999`; Get order returns 404.

Both collections include an Orders folder and are script-free so they can be run directly in Freeman.

## Try response bindings and workflows

Create a workflow using Login → Create order → Get order:

1. On Create order, add an input named `token` from Login's JSON body field `/access_token`.
2. On Get order, bind `token` from Login `/access_token` and `orderId` from Create order `/id`.
3. Add checks for Login status 200, Create order status 201, and Get order body `/id` equal to the text reference `{{orderId}}`.
4. Run the workflow and save the imported collection as a native Freeman collection to keep the workflow with it.

For two ready-made workflows reaching the same endpoint, start `bun run demo` and open [the native workflow example](../tests/fixtures/orders.freeman.json). Its collection already includes defaults and workflow definitions, but its requests also point to the local API at `127.0.0.1:3001`.

## Convert Postman or Bruno scripts

With `bun run demo` running, open [the scripted Postman collection](postman/orders.scripts.postman_collection.json) or import [the scripted Bruno directory](bruno/orders-scripts). These examples contain response assertions and writes that save the login token and an order ID. They are initially blocked from standalone execution because Freeman does not execute JavaScript.

Choose **Convert imported scripts…** and add Login → Create order → Get order. Preview the generated response bindings and checks, then apply, run, and save the new workflow. Get order should return the newly created order. Alternatively choose Login → List orders → Get order to retrieve order 1. A workflow containing only Unauthorized order passes its explicit 401 check. No token environment is required: the first two sequences capture it from Login.

The original events stay in the collection and are replaced only within the converted workflow occurrences. Editing their source requires another preview. See [the supported conversion subset](../docs/script-migration.md).

## Save environments and secrets

Open **Manage environments** above the endpoint list, name it, and load the shared environment or add values. Mark credential rows Secret, then choose **Save environment**. Values are stored in the OS keychain; their editor inputs become blank with a replacement placeholder. Select saved entries across collections, use **Save environment as new** for a separate copy, or export a portable environment with secrets left blank. See [environment behavior](../docs/environments.md).

For a native Bruno file, choose **Load environment…** and select [bruno/orders/environments/local.bru](bruno/orders/environments/local.bru). It includes numeric order/quantity values, a boolean, a JSON object, a disabled ordinary variable, and two declared secrets. The active `token` starts blank because Bruno files contain secret names without values; enter `demo-token` and save to run the local API requests. The disabled numeric `unusedPin` can remain blank. Saving before entering the token is allowed, but running stays blocked until the enabled secret is filled.

Edit the value types, save, and switch away/back to verify preservation. Export keeps public values typed and secret values blank. The source `.bru` file is unchanged. If running a converted login workflow instead, no token environment is required because that workflow captures its own token; leave this environment unselected or disable its token row.

## Linked environment inheritance

With the demo API running and either ordinary collection open:

1. Load [environments/inheritance/base.bru](environments/inheritance/base.bru), enter `demo-token` in its secret token row, then **Save environment**.
2. Load [environments/inheritance/local.bru](environments/inheritance/local.bru). It declares `extends: base`; choose the saved **base** under **Inherits from**, then save. No name matching or adjacent-file import happens automatically.
3. Inspect **Inherited variables**: `baseUrl`, numeric `orderId`, boolean `dryRun`, and the hidden token come from base. Local `quantity` is the numeric value 3.
4. Send **Get order**; the inherited order ID 1 and token produce a 200 response. Use **Edit source** on `orderId`, change it to 99999, and save. Select local again and send; it now returns 404 because the parent changed. Restore 1 in base afterward.
5. In local, choose **Override here** for `orderId` and edit the local value. Remove it to inherit again. Disabling an override also restores the parent's enabled value. Secret overrides start blank; enter your own value before running.

The child saves its local quantity and parent link, without duplicating inherited rows or credentials. **Export environment…** creates a standalone snapshot including inherited public values and blank secrets. Base cannot be deleted while local still inherits it; choose **None** and save local before deleting base. See [environment behavior](../docs/environments.md).

## Chat about tests with Ollama

Keep the demo API running and open [the ready-made workflow collection](../tests/fixtures/orders.freeman.json). In **Settings → AI provider**, connect to your existing Ollama server, select your installed model, and save. Open **AI assistant** on the right.

Ask: “Test the Create and retrieve order workflow.” The assistant proposes its declared Login → Create order → Get order sequence. No API requests run during chat. Choose **Review test plan**, inspect the bindings and checks, then **Run reviewed test plan**. The model explains the recorded outcome afterward.

To try a failure, edit Login's status check to 201 during review, then run. Login fails and later steps remain blocked. Continue chatting or use **Explain last run** without creating another order. Response contents and the login token stay local; endpoint names and variable labels are shared for planning. See [the context boundary](../docs/ai.md#what-the-model-receives).
