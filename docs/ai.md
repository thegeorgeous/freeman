# AI with Ollama

Freeman connects directly to an existing Ollama server. Configure the provider in the shared **Settings → AI provider** tab: enter the server (normally `http://127.0.0.1:11434`), click **Connect / refresh models**, choose an installed model, and **Save AI settings**. The installed `qwen3-coder:30b` has been verified. Freeman does not download models or install coding agents.

Settings are saved separately from collections in `dev.freeman.desktop/ai-settings.json`. The timeout is configurable from 1 to 120 seconds. The adapter supports unauthenticated HTTP/HTTPS servers, including proxy path prefixes; embedded credentials, query parameters, fragments, and authenticated servers are unsupported.

## Chat, review, and run

The assistant follows a component-based chat layout inspired by TanStack: formatted Markdown replies, inline proposal cards, pending/cancel/retry states, and a separate composer. It uses native Svelte components and the existing Tauri/Ollama transport; the TanStack SDK is not installed, and replies are not streamed. Enter sends a message; Shift+Enter inserts a line break. An initial workflow suggestion is shown even when an endpoint is selected: it names the open or first existing workflow, or asks for a workflow using available endpoints. Suggested prompts fill the composer without sending. Failed messages can be retried without duplicating the user turn. Scrolling up preserves your reading position; **Latest messages** returns to the bottom.

Open **AI assistant** on the right and describe what you want to test: an endpoint, several endpoints, or an existing workflow. You can discuss and refine the proposal through chat. Opening the assistant and sending messages never send requests to the tested API.

1. Ask for a test plan, for example: “Test Get product with productId 1 and expect status 200.”
2. Choose **Review test plan**. Inspect and edit its ordered endpoints, inputs, response bindings, and deterministic checks using the normal workflow editor.
3. Choose **Run reviewed test plan** explicitly. The shared executor resolves the active environment, runs each step once, and enforces the declared checks. It does not ask AI between steps.
4. Inspect results and the subsequent AI explanation. Continue chatting about the outcome, or use **Explain last run** without resending API requests.

**Save as workflow** adds the reviewed plan to the collection; use the normal collection Save action to persist it. Shared endpoint definitions remain editable independently. Editing the collection invalidates outstanding proposals; ask for a fresh one. **New** clears the current conversation.

Existing workflows can be proposed with their full bindings, checks, and script-conversion proofs retained. New plans may reference only existing collection endpoints and earlier declared steps. The host validates plans before execution. AI cannot invent endpoints, override server-address or credential inputs, execute tools, insert hidden setup, retry a request, or change a recorded check outcome. Missing details can be clarified in chat or edited during review.

Manual **Send** and **Run workflow** remain available without a model and never call AI. **Cancel run** stops downstream execution and any active model request; a cancelled reviewed run does not automatically request an explanation. **Cancel AI** cancels the current model request. Provider failures leave recorded HTTP and check results available.

## What the model receives

**Workspace context** stays visible above the conversation. Expand it to see scoped variables, request fields, all available endpoints, and **Inspect sent context** for the actual declaration catalog. Each message captures fresh context from the open window: collection, selected endpoint/workflow, request tab, active environment name, and whether a draft remains unapplied. Unapplied native/invalid-URL drafts are labelled explicitly; AI sees the last applied declaration until you apply changes.

The catalog includes endpoint names and folder grouping, HTTP methods, generated references, variable names/types/effective scope/availability, editable input labels, query/header/body field paths and types, and existing workflow bindings/check selectors. Field structure is bounded to 100 entries and six nesting levels; array structure samples the first element. Chat also includes up to twelve recent conversation messages and the latest bounded run summary. User text is sent as entered.

The catalog contains no URLs, environment values, header values, request/response bodies, credentials, binding literals, or script source. Names, field selectors, scope labels and variable labels are intentionally shared so the assistant can identify the APIs you discuss. Collection and environment names are also visible to the configured model server. Variable values remain local.

**Last run · Inspect AI context** displays the separate run summary. Both the frontend and native adapter allowlist:

- Generated step, input, and check numbers with standard HTTP methods.
- Recorded states and response status, duration, size, and truncation flag.
- Input source categories and earlier source-step numbers.
- Check categories/operators, outcomes, actual/expected types, and explicitly expected HTTP statuses.

This summary omits names, URLs, selectors, raw content, environment values, secrets, and raw error messages. It includes a bounded failure category and the earlier step that blocked later steps. The exact first error appears locally in the assistant and Results panel; it is not sent to the model. The model has no response-body evidence; it must acknowledge that limit. Deterministic checks remain authoritative even if an explanation claims otherwise.

Chat history, proposals, results, and explanations are transient. Opening another collection clears chat. Hiding the sidebar or switching to Settings preserves drafts. Below 1,100 pixels the assistant opens as a right drawer. Endpoint and response views default to **Body**.

## Bounds and verification

Catalogs support at most 100 endpoints and 100 workflows. New plans support 1–100 steps and up to 100 bindings/checks per step. Native chat validates catalog references, accepts only user/assistant history roles, and limits history to twelve messages and 32 KiB. The complete chat prompt is limited to 24 KiB, with an explicit 32,768-token Ollama context window and a 4,096-token reply budget. Oversized prompts fail visibly before inference instead of silently losing API context. Chat replies use structured JSON. Requests use Ollama's `/api/chat`, without tools or streaming; model discovery uses `/api/tags`. Redirects and implicit retries are disabled. Instructions, conversation, declaration catalog, and an expanded current-selection snapshot are included in the final user prompt. This supports locally imported models whose Ollama template is only `{{ .Prompt }}` and would otherwise discard system messages/history. The fresh selection follows older conversation so earlier endpoint mentions do not replace the current window.

Run summaries support 100 steps and 100 inputs/checks per step within 128 KiB. Standalone explanations have a 1,024-token budget and 32 KiB output limit. Normal verification uses mocked native IPC and local HTTP fixtures. Optional live tests use an existing model without pulling one:

```sh
FREEMAN_OLLAMA_MODEL=qwen3-coder:30b cargo test --offline --manifest-path src-tauri/Cargo.toml ai::tests::live_ollama_workspace_awareness -- --ignored --nocapture
FREEMAN_OLLAMA_MODEL=qwen3-coder:30b cargo test --offline --manifest-path src-tauri/Cargo.toml ai::tests::live_ollama_chat_proposal -- --ignored --nocapture
FREEMAN_OLLAMA_MODEL=qwen3-coder:30b cargo test --offline --manifest-path src-tauri/Cargo.toml ai::tests::live_ollama_explanation -- --ignored --nocapture
```

Set `FREEMAN_OLLAMA_URL` to use another server. These tests do not replace saved application settings or send requests to the tested API.
