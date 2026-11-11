# Collection imports

Postman v2.1 and Freeman JSON files open directly. Their item order, collection/folder/request authorization, scoped variables, examples, scripts, and unknown fields stay in the native document. Editing a request does not rebuild the rest of the collection.

Bruno directory import converts HTTP requests into the same editable request model. `collection.bru` and `folder.bru` supply scope data; environment files are archived separately and never appear as requests.

## Bruno conversion

- Collection, folder, and request names and documentation are mapped. Numeric `meta.seq` determines order within each directory; filename order breaks ties and orders entries without a sequence.
- Bearer, basic, API-key, explicit no-auth, and explicit inheritance are mapped. Only the selected auth configuration is active; inactive source blocks remain in the archive. Unsupported authorization types remain unsupported types and are rejected by the runner.
- Pre-request variables map to collection, folder, or request-item variables. Disabled values, descriptions, and number/boolean/object annotations are retained. Bruno imports follow [Bruno's variable precedence](https://github.com/usebruno/bruno-docs/blob/main/v2/variables/overview.mdx): collection < session environment < outer folder < inner folder < request. Explicit workflow inputs override the resulting values. Postman/Freeman collections without Bruno import metadata retain their environment-over-defaults behavior.
- Scope headers are materialized onto requests, with closer scopes overriding names case-insensitively, including disabled entries. The endpoint header editor edits that imported request. Original scope declarations remain in the archive.
- Request query/path parameters preserve disabled entries. Explicit query rows supply the query string; a URL with only path parameter declarations retains its raw query.
- Raw JSON/text/XML/SPARQL and URL-encoded bodies are mapped. Explicit body selection excludes inactive body blocks. Raw body and script text are parsed as opaque text, so braces inside strings or regular expressions do not confuse the block reader.
- Scripts and tests become item/scope events. Freeman preserves them and blocks affected requests until their events are replaced within a converted workflow occurrence or explicitly removed/disabled. It never runs Bruno or Postman JavaScript. See [script migration](script-migration.md) for previewing supported replacements.

## Conversion report and source archive

The collection view shows persistent conversion notices and expandable original source files. These are the sources and notices from import time; subsequent endpoint edits do not rewrite them.

The versioned native extension stores them alongside workflows:

```json
{
  "x-freeman": {
    "version": 1,
    "workflows": [],
    "import": {
      "version": 1,
      "format": "bruno",
      "sources": [{ "path": "collection.bru", "content": "..." }],
      "warnings": [{
        "path": "Orders/folder.bru",
        "block": "settings",
        "message": "Block preserved in source archive; its behavior is not translated.",
        "runtime": true,
        "reviewed": false
      }]
    }
  }
}
```

Native save/reopen preserves this report and the exact original UTF-8 source text. Postman export removes `x-freeman`, including the source archive. Original `bruno.json` metadata is also retained under `_bruno`.

Post-response variables, assertions, scope query parameters, settings, and other unknown blocks produce notices rather than disappearing. Unreviewed notices with `runtime: true` block affected endpoints and workflows before any workflow steps are sent. Request notices affect that request; folder notices affect descendants; collection notices affect every request. Original `_bruno.source` references keep this association intact through renames. Informational notices do not block execution.

Review the original source, handle the unsupported behavior, and check **Reviewed and handled — allow affected requests** in the import report. This saves `reviewed: true` on that notice; unchecking it restores the block. Existing reports without a reviewed field count as unreviewed. Reviewing does not translate the unsupported behavior or bypass the runner's script/auth/body restrictions. File/multipart/GraphQL body modes remain rejected until replaced, and preserved scripts must be removed or disabled explicitly. Native save/reopen keeps review decisions and the archive together.

Collection import archives Bruno environment sources without automatically selecting or saving them. Use **Environment → Load environment…** to load a `.bru` file, inspect its typed/disabled values and secret placeholders, then save it into the shared environment library. See [environment import and secrets](environments.md) for supported syntax and missing-value behavior.

The `bruno.json` `ignore` array applies before reading requests, scope files, or archived environments. Following [Bruno desktop discovery](https://github.com/usebruno/bruno/blob/main/packages/bruno-electron/src/app/collection-watcher.js#L790-L799), entries are case-sensitive literal paths relative to the collection root: `drafts` excludes that path and its descendants; `Orders/private.bru` excludes that file. Backslashes become `/`. Empty entries match nothing; wildcard characters, `!`, and trailing slashes retain their literal meaning. An entry `drafts` does not exclude `nested/drafts` or `drafts-copy`. Excluded contents never enter the source archive. Original ignore metadata remains intact. Invalid ignore arrays or non-string entries fail import. `bruno.json` itself is always read to discover the rules.

`.git`, `node_modules`, and `.freeman` are excluded at every depth, as are `.env`/`.env.*` paths; root `mocks` is excluded while nested folders named `mocks` remain eligible. Symbolic links are skipped with a notice; a symlinked `bruno.json` fails import. Explicit **Load environment…** operates independently of collection discovery exclusions. Try the excluded `private-drafts` folder in the [Bruno example](../examples/bruno/orders).

Malformed blocks, missing HTTP request blocks/URLs, invalid JSON metadata, or unreadable retained sources fail collection import with a path-specific error. Non-HTTP transports are not supported.

Imported Postman and supported Bruno environments can be saved into the shared local library and their filled designated secrets migrated into the OS keychain. Bruno files do not contain their locally stored secret values; enter them before running. Explicitly converted workflow occurrences replace their fully covered Bruno script notices without marking unrelated import notices reviewed; other settings/body/auth gaps still block execution.

The archive is limited to 8 MiB per source and 32 MiB total. No scripts, external files, or remote documentation are fetched during import.

## Verification

Rust tests cover scope conversion, ordering, auth modes, disabled values, body/script parsing, complete source retention, and native disk round trips. One Rust test passes the actual edited/saved/reloaded import into a Bun harness which prepares requests and sends them to the real local demo API. Browser coverage checks that notices and sources remain inspectable after editing and saving. The public Postman example also executes against the demo API in the Bun integration suite.
