# Saved environments and secrets

The **Environment** selector sits in the collection sidebar above the endpoint list. Choose a saved entry there, or open **Manage environments** for a full-size editor to name an environment, add variables, import files, and manage secrets or inheritance. **Done** or Escape closes the editor while retaining drafts. **Save environment** updates the selected entry; **Save environment as new** copies its local values and credentials under a new identity, retaining any parent link. Saved environments are shared across collections on this machine. Opening another collection resets the active selection; saved entries remain available in the dropdown. Switching environments, clearing, opening another collection, and closing the app guard unsaved edits. Deletion asks for confirmation and removes the saved environment and its owned credentials. Parents still used by children cannot be deleted; detach or reparent the children first.

**Load environment…** imports a Postman JSON or Bruno `.bru` environment into the editor. It does not rewrite the original file. Save explicitly to add it to the local library. Names, typed values, disabled fields, and supported metadata are retained until edited. Unsaved session values can still be used for runs without saving.

Each value has a Text, Number, Boolean, or JSON object/array selector. Editing a number or boolean preserves its JSON type. Invalid typed edits stay visible and block save, export, and runs until fixed; they are not silently replaced with the previous value.

Mark credential variables **Secret** before saving. Filled values go to the OS keychain, while the environment file stores an empty string and an opaque reference:

```json
{
  "name": "Local",
  "values": [{
    "key": "token",
    "type": "secret",
    "enabled": true,
    "value": "",
    "x-freeman-secret": "env:<environment UUID>:<credential UUID>"
  }],
  "x-freeman": { "version": 1, "environmentId": "<environment UUID>" }
}
```

Loading a saved environment never reads the keychain or fills credential values into the editor. The blank input shows **Stored in keychain; enter to replace**. Leave it blank to retain the existing credential. Enter a replacement and save to rotate it. To clear a credential, remove its row and save. Turning Secret off clears its reference and requires entering the intended public value; it does not reveal the stored credential.

Unfilled secrets can also be saved: they remain blank placeholders without a keychain reference or an empty credential. Enabled placeholders block runs until filled. Disabled missing secrets can stay blank. A saved value's optional `x-freeman-valueType` records `string`, `number`, `boolean`, or `object` independently of its Secret designation. Typed secret values are stored as text in the keychain and parsed back into the declared JSON type for execution; invalid replacements are rejected before persistence.

Enabled secrets resolve at the start of an explicit endpoint/workflow run. The resolved snapshot is used by the request runner, without replacing editor values or writing into the collection. Disabled secret rows do not cause keychain reads. A missing credential or unavailable/locked keychain stops the run before HTTP; re-enter the value or unlock the keychain. There is no plaintext fallback. Secrets may be present in the HTTP request and response like any other credential; masking the editor is not response redaction.

**Export environment…** writes the effective current values as a standalone Postman-shaped environment, including inherited values, with designated secret values blank and their local keychain references and parent identities removed. It does not read stored credentials. Enter secrets on the destination machine. Linked library documents are unchanged. Exports cannot overwrite Freeman's managed environment library. Original imported files can already contain plaintext credentials; importing does not silently modify those files. Literal credentials inside request or script source remain source data—use environment references when you do not want credentials saved in a collection.

## Linked parents and overrides

Choose one saved environment under **Inherits from**. A parent can have its own parent: Local → Team → Base. Freeman stores the relationship by stable identity, so renaming a parent keeps its children linked. Only local rows are stored in the child. Parent changes affect children after saving the parent; unsaved edits belong to the active editor.

The **Inherited variables** section shows each value's source. **Edit source** opens that environment using the existing unsaved-change guard. **Override here** copies a public value into a local row; for a secret it creates a blank local placeholder requiring your own value. It never reveals or copies the parent's stored credential into the editor. Edit local rows normally, or remove an override to inherit again.

Enabled local rows override enabled parent rows by case-sensitive variable name, regardless of public/secret designation. Disabled rows do not mask a parent; disabling an override uses the inherited value again. Closer enabled ancestors take priority over more distant ones. Types remain intact. An enabled blank secret placeholder overrides the parent and blocks execution until filled. Only effective enabled secrets are read; an overridden parent secret cannot trigger a keychain prompt or a missing-credential failure.

Every explicit endpoint/workflow run reloads the saved parent chain and resolves one in-memory snapshot. Changes made after a run begins affect the next run. **Refresh parents** refreshes the visible preview without discarding local edits. Missing parents, cycles, invalid links, and chains exceeding 32 ancestors block save/export/run; choose another parent or **None** to repair a broken relationship. Loading a broken environment for repair remains possible. Self and descendant choices are excluded from the parent selector; native validation also rejects cycles before writing files or credentials.

The native relationship is stored alongside local rows:

```json
{
  "name": "Local",
  "values": [{ "key": "baseUrl", "value": "http://localhost:3001" }],
  "x-freeman": { "version": 1, "parentId": "<saved parent UUID>" }
}
```

## Bruno environment files

The imported name comes from the filename. `vars` maps to ordered values, including `~disabled` entries; `@string`, `@number`, `@boolean`, and `@object` annotations map to declared value types. JSON objects/arrays, triple-quoted multiline values, descriptions, original annotations, and color metadata are retained. Repeated type annotations use the last one. Number/boolean/object annotations require valid literal JSON of the matching type; dynamic typed expressions are not interpreted.

Bruno's [`vars:secret` array](https://github.com/usebruno/bruno/blob/main/packages/bruno-lang/v2/src/envToJson.js) contains names, not the locally stored secret values. These import as Secret placeholders, including their disabled state and declared type. Freeman does not read Bruno's private credential storage. Enter those values locally, save, and run; there is no attempt to infer or retrieve missing credentials elsewhere.

`extends: Base` and a one-entry list such as `extends [Base]` retain the declared parent name for explicit linking. Load and save the base environment first, then load the child and select its saved parent under **Inherits from**. The editor displays the imported name and blocks save/export/run until you link it or explicitly choose **None**. Names are not matched automatically, and adjacent files are not read. Once saved, the relationship stays linked and editable within Freeman. Try the [base](../examples/environments/inheritance/base.bru) and [local](../examples/environments/inheritance/local.bru) example files.

Imports reject multiple parents, external secret providers, unknown sections/annotations, duplicate variable names, and unsupported or malformed syntax with filename/line diagnostics. Multiline descriptions are not supported yet. A failed import keeps the current editor and library unchanged. No adjacent files, providers, scripts, or network services are followed. Files are limited to 1 MiB and 10,000 variables.

Environment documents retain filename/provenance and annotations, without archiving the raw `.bru` text. This prevents a later Secret designation from leaving its old value inside a raw source copy in the saved/exported environment. External files and existing collection source archives are not rewritten by this action. Collection import still archives environment files separately and never activates or saves them automatically; explicitly select the `.bru` file through **Load environment…**.

Try [the local Bruno environment example](../examples/bruno/orders/environments/local.bru). Collection variable precedence stays determined by the active collection, regardless of whether the selected environment came from Postman or Bruno.

## Persistence

Files live under the OS app-local-data directory for `dev.freeman.desktop`, in `environments/<UUID>.json`. The keychain service is `dev.freeman.desktop`; account names are opaque environment/credential identities. macOS uses Keychain, Windows uses Credential Manager, and Linux uses Secret Service. A working desktop keychain is required for stored secrets. Only macOS native keychain behavior has been verified in this development environment.

Library operations run on the blocking pool and serialize keychain reads/saves/deletes. Secret changes create new credentials before an atomic sanitized file replacement. Failed writes roll back new credentials and retain the previous file. Successful saves remove replaced credentials; save-as copies credentials under a new identity. Cleanup failures are reported and can leave an unused keychain entry, without putting its value in JSON. Normal tests inject a credential store; an opt-in native smoke test touches only a unique temporary test entry.

Bruno imports preserve request > inner folder > outer folder > environment > collection precedence. Ordinary Freeman/Postman collections keep environment-over-defaults behavior. Explicit workflow inputs win in either case. Workflow outputs are local to a run and never update saved environments.
