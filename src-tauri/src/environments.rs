//! Environment persistence keeps designated secret values out of JSON. The store
//! is injected so failure, rollback and missing-key behavior can be tested without
//! touching the developer's keychain.
use crate::schema::environment::{EnvValue, Environment};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const REFERENCE: &str = "x-freeman-secret";
const SERVICE: &str = "dev.freeman.desktop";
pub(crate) fn parse_typed_value(kind: &str, raw: &str) -> Result<Value, String> {
    if kind == "string" {
        return Ok(json!(raw));
    }
    let value: Value =
        serde_json::from_str(raw).map_err(|_| format!("Enter a valid {kind} value."))?;
    let valid = match kind {
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "object" => value.is_object() || value.is_array(),
        _ => false,
    };
    if valid {
        Ok(value)
    } else {
        Err(format!("Enter a valid {kind} value."))
    }
}
fn value_kind(row: &Value) -> Result<&str, String> {
    match row.get("x-freeman-valueType") {
        None => Ok("string"),
        Some(Value::String(kind))
            if ["string", "number", "boolean", "object"].contains(&kind.as_str()) =>
        {
            Ok(kind)
        }
        _ => Err("Unsupported environment variable value type.".into()),
    }
}
pub trait SecretStore {
    fn get(&self, account: &str) -> Result<String, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}
pub struct Keychain;
impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Result<String, String> {
        keyring::Entry::new(SERVICE, account).and_then(|entry|entry.get_password())
            .map_err(|_|"Secret is missing or the OS keychain is locked/unavailable. Re-enter the value or unlock the keychain.".into())
    }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, account).and_then(|entry|entry.set_password(value))
            .map_err(|_|"Cannot store secret in the OS keychain. Unlock it and retry; no plaintext fallback was used.".into())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        match keyring::Entry::new(SERVICE, account).and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("An unused credential could not be removed from the OS keychain.".into()),
        }
    }
}

#[derive(Serialize)]
pub struct Summary {
    pub id: String,
    pub name: String,
    pub variables: usize,
    #[serde(rename = "parentId")]
    pub parent_id: Option<String>,
}
#[derive(Serialize)]
pub struct InheritedValue {
    pub row: Value,
    #[serde(rename = "environmentId")]
    pub environment_id: String,
    #[serde(rename = "environmentName")]
    pub environment_name: String,
    pub overridden: bool,
}
#[derive(Serialize)]
pub struct Effective {
    pub values: Vec<Value>,
    pub inherited: Vec<InheritedValue>,
}
#[derive(Serialize)]
pub struct Saved {
    pub id: String,
    pub environment: Value,
    pub warnings: Vec<String>,
}
pub struct Repository<'a> {
    pub root: &'a Path,
    pub secrets: &'a dyn SecretStore,
}
fn valid_id(id: &str) -> Result<(), String> {
    if Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
        Ok(())
    } else {
        Err("Invalid saved environment identity.".into())
    }
}
fn reference(value: &Value) -> Result<Option<&str>, String> {
    let Some(value) = value.get(REFERENCE) else {
        return Ok(None);
    };
    let account = value.as_str().ok_or("Malformed keychain reference.")?;
    let parts: Vec<_> = account.split(':').collect();
    if parts.len() != 3
        || parts[0] != "env"
        || valid_id(parts[1]).is_err()
        || valid_id(parts[2]).is_err()
    {
        return Err("Malformed keychain reference.".into());
    }
    Ok(Some(account))
}
fn validate(environment: &Value) -> Result<(), String> {
    serde_json::from_value::<Environment>(environment.clone())
        .map_err(|_| "Invalid environment document.".to_string())?;
    if environment["name"].as_str().unwrap_or("").trim().is_empty() {
        return Err("Give the environment a name.".into());
    }
    if let Some(extension) = environment.get("x-freeman") {
        if !extension.is_object() || extension["version"] != 1 {
            return Err(
                "Unsupported environment extension. Original document remains unchanged.".into(),
            );
        }
        if let Some(parent) = extension.get("parentId") {
            valid_id(
                parent
                    .as_str()
                    .ok_or("Invalid parent environment identity.")?,
            )?;
        }
        if let Some(parent) = extension.get("unresolvedParent") {
            if !parent.as_str().is_some_and(|name| !name.trim().is_empty()) {
                return Err("Invalid imported parent environment name.".into());
            }
        }
    }
    for row in environment["values"].as_array().into_iter().flatten() {
        reference(row)?;
        let kind = value_kind(row)?;
        if row["type"] == "secret" && !row["value"].is_null() && !row["value"].is_string() {
            return Err("Secret values must be text.".into());
        }
        if row["type"] != "secret" && row.get(REFERENCE).is_some() {
            return Err(
                "Remove the keychain reference before changing a secret to a public value.".into(),
            );
        }
        if row["type"] == "secret" && row["value"].as_str().is_some_and(|value| !value.is_empty()) {
            parse_typed_value(kind, row["value"].as_str().unwrap())?;
        } else if row["type"] != "secret" && row.get("x-freeman-valueType").is_some() {
            let valid = match kind {
                "string" => row["value"].is_string(),
                "number" => row["value"].is_number(),
                "boolean" => row["value"].is_boolean(),
                "object" => row["value"].is_object() || row["value"].is_array(),
                _ => false,
            };
            if !valid {
                return Err(format!(
                    "Variable {} requires a {kind} value.",
                    row["key"].as_str().unwrap_or("")
                ));
            }
        }
    }
    Ok(())
}
impl Repository<'_> {
    /// Resolve declarations only. No credential reads occur until a run requests them.
    pub fn effective(&self, environment: &Value) -> Result<Effective, String> {
        validate(environment)?;
        let mut chain = vec![];
        let mut seen = HashSet::new();
        if let Some(id) = environment["x-freeman"]["environmentId"].as_str() {
            valid_id(id)?;
            seen.insert(id.to_string());
        }
        let mut current = environment.clone();
        loop {
            if let Some(name) = current["x-freeman"]["unresolvedParent"].as_str() {
                return Err(format!("Link imported parent environment “{name}” to a saved environment, or explicitly choose None."));
            }
            let Some(parent) = current["x-freeman"]["parentId"].as_str() else {
                break;
            };
            if !seen.insert(parent.to_string()) {
                return Err(
                    "Environment inheritance contains a cycle. Choose a different parent.".into(),
                );
            }
            if chain.len() >= 32 {
                return Err("Environment inheritance exceeds the 32-parent limit.".into());
            }
            let value = self
                .load(parent)
                .map_err(|error| format!("Parent environment could not be loaded: {error}"))?;
            chain.push((parent.to_string(), value.clone()));
            current = value;
        }
        let enabled = |row: &Value| row["disabled"] != true && row["enabled"] != false;
        let mut inherited: Vec<InheritedValue> = vec![];
        for (id, ancestor) in chain.into_iter().rev() {
            for row in ancestor["values"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|row| enabled(row))
            {
                inherited.retain(|old| old.row["key"] != row["key"]);
                inherited.push(InheritedValue {
                    row: row.clone(),
                    environment_id: id.clone(),
                    environment_name: ancestor["name"].as_str().unwrap_or("").into(),
                    overridden: false,
                });
            }
        }
        let own = environment["values"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for inherited in &mut inherited {
            inherited.overridden = own
                .iter()
                .any(|row| enabled(row) && row["key"] == inherited.row["key"]);
        }
        let mut values: Vec<Value> = inherited
            .iter()
            .filter(|row| !row.overridden)
            .map(|row| row.row.clone())
            .collect();
        // Disabled local declarations remain visible without suppressing inherited values.
        // Keep only the last enabled local value for a key before reading credentials.
        for row in own {
            if enabled(&row) {
                values.retain(|old| !enabled(old) || old["key"] != row["key"]);
            }
            values.push(row);
        }
        Ok(Effective { values, inherited })
    }
    pub fn resolve_document(&self, environment: &Value) -> Result<Vec<Value>, String> {
        resolve(self.effective(environment)?.values, self.secrets)
    }
    pub fn export_document(&self, path: &Path, environment: &Value) -> Result<(), String> {
        let mut flattened = environment.clone();
        flattened["values"] = json!(self.effective(environment)?.values);
        if let Some(extension) = flattened
            .get_mut("x-freeman")
            .and_then(Value::as_object_mut)
        {
            extension.remove("parentId");
            extension.remove("unresolvedParent");
        }
        export(path, flattened)
    }
    fn path(&self, id: &str) -> Result<PathBuf, String> {
        valid_id(id)?;
        Ok(self.root.join(format!("{id}.json")))
    }
    pub fn load(&self, id: &str) -> Result<Value, String> {
        let raw = fs::read(self.path(id)?)
            .map_err(|_| "Saved environment could not be opened.".to_string())?;
        let value: Value = serde_json::from_slice(&raw)
            .map_err(|_| "Saved environment is not valid JSON.".to_string())?;
        validate(&value)?;
        Ok(value)
    }
    pub fn list(&self) -> Result<Vec<Summary>, String> {
        if !self.root.exists() {
            return Ok(vec![]);
        }
        let mut result = vec![];
        for entry in fs::read_dir(self.root)
            .map_err(|_| "Cannot read saved environment directory.".to_string())?
        {
            let path = entry
                .map_err(|_| "Cannot read saved environment entry.".to_string())?
                .path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if valid_id(id).is_err() {
                continue;
            }
            let value = self.load(id)?;
            result.push(Summary {
                id: id.into(),
                name: value["name"].as_str().unwrap_or("").into(),
                variables: value["values"].as_array().map_or(0, Vec::len),
                parent_id: value["x-freeman"]["parentId"].as_str().map(str::to_string),
            });
        }
        result.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
        Ok(result)
    }
    pub fn save(&self, id: Option<&str>, mut environment: Value) -> Result<Saved, String> {
        validate(&environment)?;
        let id = id
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        // Validate the proposed graph under the destination identity before writing
        // credentials or files. Save-as may legitimately inherit from its source.
        let extension = environment
            .as_object_mut()
            .unwrap()
            .entry("x-freeman")
            .or_insert_with(|| json!({"version":1}));
        extension["environmentId"] = json!(id);
        self.effective(&environment)?;
        let path = self.path(&id)?;
        let previous = if path.exists() {
            Some(self.load(&id)?)
        } else {
            None
        };
        let prefix = format!("env:{id}:");
        let mut created = vec![];
        let attempt = (|| -> Result<(), String> {
            if let Some(rows) = environment["values"].as_array_mut() {
                for row in rows {
                    if row["type"] != "secret" {
                        continue;
                    }
                    let plain = row["value"].as_str().unwrap_or("");
                    let old = reference(row)?;
                    // Missing secrets stay placeholders without empty credentials.
                    if plain.is_empty() && old.is_none() {
                        row["value"] = json!("");
                        continue;
                    }
                    let account = if plain.is_empty()
                        && old.is_some_and(|account| account.starts_with(&prefix))
                    {
                        old.unwrap().to_string()
                    } else {
                        let secret = if !plain.is_empty() {
                            plain.to_string()
                        } else if let Some(old) = old {
                            self.secrets.get(old)?
                        } else {
                            return Err(format!(
                                "Enter a value for secret variable {} before saving.",
                                row["key"].as_str().unwrap_or("")
                            ));
                        };
                        let account = format!("{prefix}{}", Uuid::new_v4());
                        self.secrets.set(&account, &secret)?;
                        created.push(account.clone());
                        account
                    };
                    row["value"] = json!("");
                    row[REFERENCE] = json!(account);
                }
            }
            let object = environment.as_object_mut().unwrap();
            let extension = object
                .entry("x-freeman")
                .or_insert_with(|| json!({"version":1}));
            extension["environmentId"] = json!(id);
            fs::create_dir_all(self.root)
                .map_err(|_| "Cannot create environment directory.".to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(self.root, fs::Permissions::from_mode(0o700))
                    .map_err(|_| "Cannot protect environment directory.".to_string())?;
            }
            let bytes = serde_json::to_vec_pretty(&environment)
                .map_err(|_| "Cannot encode environment.".to_string())?;
            crate::commands::atomic_write(&path, &bytes)
                .map_err(|_| "Cannot save environment. The previous file was kept.".to_string())?;
            Ok(())
        })();
        if let Err(error) = attempt {
            for account in created {
                let _ = self.secrets.delete(&account);
            }
            return Err(error);
        }
        let retained = references(&environment);
        let mut warnings = vec![];
        if let Some(previous) = previous {
            for account in references(&previous)
                .difference(&retained)
                .filter(|account| account.starts_with(&prefix))
            {
                if let Err(error) = self.secrets.delete(account) {
                    warnings.push(error);
                }
            }
        }
        Ok(Saved {
            id,
            environment,
            warnings,
        })
    }
    pub fn delete(&self, id: &str) -> Result<Vec<String>, String> {
        let environment = self.load(id)?;
        let dependents: Vec<_> = self
            .list()?
            .into_iter()
            .filter(|entry| entry.parent_id.as_deref() == Some(id))
            .map(|entry| entry.name)
            .collect();
        if !dependents.is_empty() {
            return Err(format!("Cannot delete this parent environment. Detach or reparent these children first: {}.", dependents.join(", ")));
        }
        fs::remove_file(self.path(id)?)
            .map_err(|_| "Cannot delete saved environment.".to_string())?;
        let prefix = format!("env:{id}:");
        Ok(references(&environment)
            .into_iter()
            .filter(|account| account.starts_with(&prefix))
            .filter_map(|account| self.secrets.delete(&account).err())
            .collect())
    }
}
fn references(value: &Value) -> HashSet<String> {
    value["values"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row[REFERENCE].as_str().map(str::to_string))
        .collect()
}
pub fn resolve(mut rows: Vec<Value>, secrets: &dyn SecretStore) -> Result<Vec<Value>, String> {
    for row in &mut rows {
        serde_json::from_value::<EnvValue>(row.clone())
            .map_err(|_| "Invalid environment variable.".to_string())?;
        if row["disabled"] == true || row["enabled"] == false {
            continue;
        }
        if row["type"] == "secret" {
            let kind = value_kind(row)?;
            let entered = row["value"].as_str().unwrap_or("");
            let text = if !entered.is_empty() {
                entered.to_string()
            } else if let Some(account) = reference(row)? {
                secrets.get(account).map_err(|error| {
                    format!(
                        "Secret variable {}: {error}",
                        row["key"].as_str().unwrap_or("")
                    )
                })?
            } else {
                return Err(format!(
                    "Secret variable {} has no value. Enter it or select its saved environment.",
                    row["key"].as_str().unwrap_or("")
                ));
            };
            row["value"] = parse_typed_value(kind, &text).map_err(|_| {
                format!(
                    "Secret variable {} requires a valid {kind} value. Enter a replacement.",
                    row["key"].as_str().unwrap_or("")
                )
            })?;
        }
        row.as_object_mut().unwrap().remove(REFERENCE);
    }
    Ok(rows)
}
pub fn export(path: &Path, mut environment: Value) -> Result<(), String> {
    validate(&environment)?;
    for row in environment["values"].as_array_mut().into_iter().flatten() {
        if row["type"] == "secret" {
            row["value"] = json!("");
            row.as_object_mut().unwrap().remove(REFERENCE);
        }
    }
    if let Some(extension) = environment
        .get_mut("x-freeman")
        .and_then(Value::as_object_mut)
    {
        extension.remove("environmentId");
    }
    crate::commands::atomic_write(
        path,
        &serde_json::to_vec_pretty(&environment)
            .map_err(|_| "Cannot encode environment.".to_string())?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn child(name: &str, parent: &str, values: Value) -> Value {
        json!({"name":name,"values":values,"x-freeman":{"version":1,"parentId":parent}})
    }
    #[test]
    fn shipped_inheritance_examples_import_link_save_reload_and_export_without_copying_parent_secrets(
    ) {
        let source =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../examples/environments/inheritance");
        let mut base =
            crate::commands::load_environment(source.join("base.bru").to_string_lossy().into())
                .unwrap();
        let mut local =
            crate::commands::load_environment(source.join("local.bru").to_string_lossy().into())
                .unwrap();
        assert_eq!(local["x-freeman"]["unresolvedParent"], "base");
        base["values"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["key"] == "token")
            .unwrap()["value"] = json!("demo-token");
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let base = repo.save(None, base).unwrap();
        assert!(
            repo.save(None, local.clone()).is_err(),
            "imported parent must be explicitly linked"
        );
        local["x-freeman"]
            .as_object_mut()
            .unwrap()
            .remove("unresolvedParent");
        local["x-freeman"]["parentId"] = json!(base.id);
        let local = repo.save(None, local).unwrap();
        assert_eq!(
            secrets.values.borrow().len(),
            1,
            "child save does not duplicate parent credentials"
        );
        let document = repo.load(&local.id).unwrap();
        assert_eq!(document["values"].as_array().unwrap().len(), 1);
        let values = repo.resolve_document(&document).unwrap();
        for (key, value) in [
            ("quantity", json!(3)),
            ("orderId", json!(1)),
            ("dryRun", json!(false)),
            ("token", json!("demo-token")),
        ] {
            assert_eq!(
                values.iter().find(|row| row["key"] == key).unwrap()["value"],
                value
            );
        }
        let target = root.join("portable.json");
        repo.export_document(&target, &document).unwrap();
        let exported = fs::read_to_string(&target).unwrap();
        assert!(!exported.contains("demo-token"));
        assert!(!exported.contains("parentId"));
        assert!(!exported.contains(REFERENCE));
        repo.delete(&local.id).unwrap();
        repo.delete(&base.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn linked_chains_preserve_local_rows_and_resolve_latest_typed_values_and_sources() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let base = repo.save(None, json!({"name":"Base","values":[{"key":"count","value":2},{"key":"config","value":{"ids":[1]},"x-freeman-valueType":"object"},{"key":"disabled","value":"ignored","enabled":false}]})).unwrap();
        let team = repo
            .save(
                None,
                child("Team", &base.id, json!([{"key":"count","value":3}])),
            )
            .unwrap();
        let local = repo
            .save(
                None,
                child(
                    "Local",
                    &team.id,
                    json!([{"key":"count","value":99,"disabled":true}]),
                ),
            )
            .unwrap();
        assert_eq!(local.environment["values"].as_array().unwrap().len(), 1);
        let before = repo.effective(&local.environment).unwrap();
        assert_eq!(before.values[0]["value"], json!({"ids":[1]}));
        assert_eq!(before.values[1]["value"], 3);
        assert_eq!(before.inherited[1].environment_id, team.id);
        let mut edit = team.environment;
        edit["name"] = json!("Team renamed");
        edit["values"][0]["value"] = json!(4);
        repo.save(Some(&team.id), edit).unwrap();
        let now = repo.effective(&repo.load(&local.id).unwrap()).unwrap();
        assert_eq!(now.values[1]["value"], 4);
        assert_eq!(now.inherited[1].environment_name, "Team renamed");
        assert_eq!(
            before.values[1]["value"], 3,
            "existing run snapshot remains unchanged"
        );
        let mut overridden = local.environment.clone();
        overridden["values"][0]["disabled"] = json!(false);
        let merged = repo.effective(&overridden).unwrap();
        assert_eq!(merged.values[1]["value"], 99);
        assert!(merged.inherited[1].overridden);
        assert!(repo.delete(&team.id).unwrap_err().contains("Local"));
        assert_eq!(
            repo.load(&local.id).unwrap()["x-freeman"]["parentId"],
            team.id
        );
        repo.delete(&local.id).unwrap();
        repo.delete(&team.id).unwrap();
        repo.delete(&base.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn inherited_secret_resolution_reads_only_winners_and_export_is_flattened_without_credentials()
    {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let base = repo.save(None, json!({"name":"Base","values":[{"key":"token","type":"secret","value":"parent-private"},{"key":"pin","type":"secret","value":"2","x-freeman-valueType":"number"},{"key":"missing","type":"secret","value":""}]})).unwrap();
        let local = repo.save(None, child("Local", &base.id, json!([{"key":"token","value":"public override"},{"key":"missing","value":false,"x-freeman-valueType":"boolean"}]))).unwrap();
        assert_eq!(
            secrets.reads.get(),
            0,
            "save/preview do not resolve inherited secrets"
        );
        let effective = repo.effective(&local.environment).unwrap();
        assert_eq!(secrets.reads.get(), 0);
        assert_eq!(
            effective
                .inherited
                .iter()
                .filter(|row| row.overridden)
                .count(),
            2
        );
        let rows = repo.resolve_document(&local.environment).unwrap();
        assert_eq!(secrets.reads.get(), 1);
        assert_eq!(rows[0]["value"], 2);
        assert_eq!(rows[2]["value"], false);
        let copy = repo.save(None, local.environment.clone()).unwrap();
        assert_eq!(copy.environment["x-freeman"]["parentId"], base.id);
        assert_eq!(secrets.reads.get(), 1);
        let target = root.join("portable.json");
        repo.export_document(&target, &local.environment).unwrap();
        assert_eq!(
            secrets.reads.get(),
            1,
            "export does not resolve credentials"
        );
        let text = fs::read_to_string(&target).unwrap();
        let exported: Value = serde_json::from_str(&text).unwrap();
        assert!(!text.contains("parent-private"));
        assert!(!text.contains(REFERENCE));
        assert!(!text.contains("parentId"));
        assert!(!text.contains("environmentId"));
        assert_eq!(exported["values"][0]["value"], "");
        assert_eq!(exported["values"][0]["x-freeman-valueType"], "number");
        secrets.values.borrow_mut().clear();
        assert!(repo.resolve_document(&local.environment).is_err());
        let mut disabled_override = local.environment.clone();
        disabled_override["values"]
            .as_array_mut()
            .unwrap()
            .push(json!({"key":"pin","value":true}));
        assert!(
            repo.resolve_document(&disabled_override).is_ok(),
            "overridden missing credential is not read"
        );
        repo.delete(&copy.id).unwrap();
        repo.delete(&local.id).unwrap();
        repo.delete(&base.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn invalid_inheritance_never_changes_files_or_credentials_and_broken_links_can_be_repaired() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let base = repo.save(None, sample()).unwrap();
        let local = repo
            .save(None, child("Local", &base.id, json!([])))
            .unwrap();
        let mut cyclic = base.environment.clone();
        cyclic["x-freeman"]["parentId"] = json!(local.id);
        cyclic["values"][1]["value"] = json!("replacement");
        assert!(repo
            .save(Some(&base.id), cyclic)
            .err()
            .unwrap()
            .contains("cycle"));
        assert_eq!(repo.load(&base.id).unwrap(), base.environment);
        assert_eq!(secrets.values.borrow().len(), 1);
        let mut self_link = base.environment.clone();
        self_link["x-freeman"]["parentId"] = json!(base.id);
        assert!(repo.save(Some(&base.id), self_link).is_err());
        let missing = child("Missing", &Uuid::new_v4().to_string(), json!([]));
        assert!(repo.save(None, missing).is_err());
        let unresolved = json!({"name":"Imported","values":[],"x-freeman":{"version":1,"unresolvedParent":"Base"}});
        assert!(repo
            .effective(&unresolved)
            .err()
            .unwrap()
            .contains("Link imported parent"));
        // External removal cannot make the child silently run with partial values.
        fs::remove_file(repo.path(&base.id).unwrap()).unwrap();
        let mut loaded = repo.load(&local.id).unwrap();
        assert!(repo.resolve_document(&loaded).is_err());
        loaded["x-freeman"]
            .as_object_mut()
            .unwrap()
            .remove("parentId");
        repo.save(Some(&local.id), loaded).unwrap();
        repo.delete(&local.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn malformed_parent_id_and_excessive_or_disk_corrupted_cycles_are_rejected() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        assert!(repo
            .save(None, child("Bad", "../outside", json!([])))
            .is_err());
        let mut previous = repo.save(None, json!({"name":"Root","values":[]})).unwrap();
        for index in 0..32 {
            previous = repo
                .save(
                    None,
                    child(&format!("Level {index}"), &previous.id, json!([])),
                )
                .unwrap();
        }
        assert!(repo
            .save(None, child("Too deep", &previous.id, json!([])))
            .err()
            .unwrap()
            .contains("32-parent"));
        let mut corrupt = previous.environment;
        corrupt["x-freeman"]["parentId"] = json!(previous.id);
        fs::write(
            repo.path(&previous.id).unwrap(),
            serde_json::to_vec(&corrupt).unwrap(),
        )
        .unwrap();
        assert!(repo
            .resolve_document(&repo.load(&previous.id).unwrap())
            .err()
            .unwrap()
            .contains("cycle"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn marking_an_imported_public_value_secret_leaves_no_raw_value_copy_in_saved_or_exported_metadata(
    ) {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let mut environment = crate::importers::bruno_environment::parse(
            "vars {\n  @description('API token')\n  token: PRIVATE_VALUE_SENTINEL\n}\n",
            "Local.bru",
        )
        .unwrap();
        environment["values"][0]["type"] = json!("secret");
        let saved = repo.save(None, environment).unwrap();
        assert!(!fs::read_to_string(repo.path(&saved.id).unwrap())
            .unwrap()
            .contains("PRIVATE_VALUE_SENTINEL"));
        let target = root.join("export.json");
        export(&target, saved.environment).unwrap();
        assert!(!fs::read_to_string(target)
            .unwrap()
            .contains("PRIVATE_VALUE_SENTINEL"));
        repo.delete(&saved.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn public_bruno_environment_imports_saves_resolves_and_executes_with_types_intact() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let project = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let source = project.join("examples/bruno/orders/environments/local.bru");
        let original = fs::read(&source).unwrap();
        let mut environment =
            crate::commands::load_environment(source.to_string_lossy().into()).unwrap();
        assert_eq!(environment["name"], "local");
        let token = environment["values"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["key"] == "token")
            .unwrap();
        token["value"] = json!("demo-token");
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let saved = repo.save(None, environment).unwrap();
        assert!(
            !fs::read_to_string(repo.path(&saved.id).unwrap())
                .unwrap()
                .contains("demo-token"),
            "secret values must not survive in metadata or source copies"
        );
        let linked = repo
            .save(None, child("Linked local", &saved.id, json!([])))
            .unwrap();
        let loaded = repo.load(&linked.id).unwrap();
        let rows = repo.resolve_document(&loaded).unwrap();
        let mut collection = serde_json::to_value(
            crate::importers::bruno::import_bruno_collection(
                &project.join("examples/bruno/orders"),
            )
            .unwrap(),
        )
        .unwrap();
        for row in collection["variable"].as_array_mut().unwrap() {
            if row["key"] == "token" {
                row["value"] = json!("incorrect-default");
            }
        }
        let payload = json!({"collection":collection,"environment":rows});
        let mut child = Command::new("bun")
            .arg("tests/support/run-bruno-environment.mjs")
            .current_dir(project)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        repo.delete(&linked.id).unwrap();
        repo.delete(&saved.id).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(fs::read(source).unwrap(), original);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    #[test]
    fn bruno_secret_placeholders_save_without_credentials_and_resolve_only_when_filled() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let environment = crate::importers::bruno_environment::parse(
            "vars {\n  @number\n  count: 0\n}\nvars:secret [\n  token,\n  @number\n  ~pin\n]\n",
            "Local.bru",
        )
        .unwrap();
        let saved = repo.save(None, environment).unwrap();
        assert!(secrets.values.borrow().is_empty());
        assert!(saved.environment["values"][1].get(REFERENCE).is_none());
        assert_eq!(repo.load(&saved.id).unwrap(), saved.environment);
        let mut rows = saved.environment["values"].as_array().unwrap().clone();
        assert!(resolve(rows.clone(), &secrets)
            .unwrap_err()
            .contains("token has no value"));
        rows[1]["enabled"] = json!(false);
        assert!(resolve(rows, &secrets).is_ok());
        let mut filled = saved.environment.clone();
        filled["values"][1]["value"] = json!("private-imported-token");
        let replaced = repo.save(Some(&saved.id), filled).unwrap();
        let disk = fs::read_to_string(repo.path(&saved.id).unwrap()).unwrap();
        assert!(!disk.contains("private-imported-token"));
        let resolved = resolve(
            replaced.environment["values"].as_array().unwrap().clone(),
            &secrets,
        )
        .unwrap();
        assert_eq!(resolved[0]["value"], 0);
        assert_eq!(resolved[1]["value"], "private-imported-token");
        repo.delete(&saved.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn typed_secrets_resolve_to_json_and_invalid_values_never_replace_a_saved_environment() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let saved=repo.save(None,json!({"name":"Typed secrets","values":[
            {"key":"number","type":"secret","value":"42","x-freeman-valueType":"number"},
            {"key":"flag","type":"secret","value":"false","x-freeman-valueType":"boolean"},
            {"key":"config","type":"secret","value":"{\"ids\":[1]}","x-freeman-valueType":"object"}
        ]})).unwrap();
        let resolved = resolve(
            saved.environment["values"].as_array().unwrap().clone(),
            &secrets,
        )
        .unwrap();
        assert_eq!(resolved[0]["value"], 42);
        assert_eq!(resolved[1]["value"], false);
        assert_eq!(resolved[2]["value"], json!({"ids":[1]}));
        let mut invalid = saved.environment.clone();
        invalid["values"][0]["value"] = json!("PRIVATE_INVALID_NUMBER");
        let error = repo.save(Some(&saved.id), invalid).err().unwrap();
        assert!(!error.contains("PRIVATE_INVALID_NUMBER"));
        assert_eq!(repo.load(&saved.id).unwrap(), saved.environment);
        let export_path = root.join("export.json");
        export(&export_path, saved.environment.clone()).unwrap();
        let exported: Value = serde_json::from_slice(&fs::read(export_path).unwrap()).unwrap();
        assert_eq!(exported["values"][0]["value"], "");
        assert!(exported["values"][0].get(REFERENCE).is_none());
        let account = saved.environment["values"][0][REFERENCE].as_str().unwrap();
        secrets
            .values
            .borrow_mut()
            .insert(account.into(), "PRIVATE_CORRUPT_NUMBER".into());
        let error = resolve(
            saved.environment["values"].as_array().unwrap().clone(),
            &secrets,
        )
        .unwrap_err();
        assert!(error.contains("number"));
        assert!(!error.contains("PRIVATE_CORRUPT_NUMBER"));
        repo.delete(&saved.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
    };
    #[derive(Default)]
    struct Memory {
        values: RefCell<HashMap<String, String>>,
        fail_after: Cell<Option<usize>>,
        reads: Cell<usize>,
    }
    impl SecretStore for Memory {
        fn get(&self, account: &str) -> Result<String, String> {
            self.reads.set(self.reads.get() + 1);
            self.values
                .borrow()
                .get(account)
                .cloned()
                .ok_or("Secret unavailable".into())
        }
        fn set(&self, account: &str, value: &str) -> Result<(), String> {
            if self.fail_after.get() == Some(0) {
                return Err("Keychain unavailable".into());
            }
            if let Some(left) = self.fail_after.get() {
                self.fail_after.set(Some(left - 1));
            }
            self.values
                .borrow_mut()
                .insert(account.into(), value.into());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.values.borrow_mut().remove(account);
            Ok(())
        }
    }
    fn root() -> PathBuf {
        std::env::temp_dir().join(format!("freeman-environments-{}", Uuid::new_v4()))
    }
    fn sample() -> Value {
        json!({"name":"Local","future":{"keep":true},"values":[{"key":"baseUrl","value":"http://localhost:3001","annotation":"preserve"},{"key":"token","value":"private-token","type":"secret","enabled":true}]})
    }
    #[test]
    fn persists_references_and_resolves_only_for_runs() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let saved = repo.save(None, sample()).unwrap();
        let on_disk = fs::read_to_string(repo.path(&saved.id).unwrap()).unwrap();
        assert!(!on_disk.contains("private-token"));
        assert_eq!(saved.environment["values"][1]["value"], "");
        assert_eq!(repo.load(&saved.id).unwrap(), saved.environment);
        assert_eq!(
            secrets.reads.get(),
            0,
            "loading/listing must not read keychain"
        );
        assert_eq!(repo.list().unwrap()[0].name, "Local");
        let rows = resolve(
            saved.environment["values"].as_array().unwrap().clone(),
            &secrets,
        )
        .unwrap();
        assert_eq!(rows[1]["value"], "private-token");
        assert!(rows[1].get(REFERENCE).is_none());
        assert_eq!(saved.environment["future"]["keep"], true);
        repo.delete(&saved.id).unwrap();
        assert!(secrets.values.borrow().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn updates_rotate_credentials_and_save_as_is_independent() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let first = repo.save(None, sample()).unwrap();
        let original = first.environment["values"][1][REFERENCE]
            .as_str()
            .unwrap()
            .to_string();
        let copy = repo.save(None, first.environment.clone()).unwrap();
        let mut changed = first.environment;
        changed["values"][1]["value"] = json!("new-token");
        let second = repo.save(Some(&first.id), changed).unwrap();
        assert!(!secrets.values.borrow().contains_key(&original));
        assert_eq!(secrets.values.borrow().len(), 2);
        assert_eq!(
            resolve(
                copy.environment["values"].as_array().unwrap().clone(),
                &secrets
            )
            .unwrap()[1]["value"],
            "private-token"
        );
        assert_eq!(
            resolve(
                second.environment["values"].as_array().unwrap().clone(),
                &secrets
            )
            .unwrap()[1]["value"],
            "new-token"
        );
        repo.delete(&first.id).unwrap();
        repo.delete(&copy.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn keychain_and_disk_failures_rollback_new_keys_without_overwriting_old_data() {
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let first = repo.save(None, sample()).unwrap();
        let mut changed = sample();
        changed["values"][1]["value"] = json!("replacement");
        changed["values"]
            .as_array_mut()
            .unwrap()
            .push(json!({"key":"second","type":"secret","value":"another"}));
        secrets.fail_after.set(Some(1));
        assert!(repo.save(Some(&first.id), changed).is_err());
        assert_eq!(repo.load(&first.id).unwrap(), first.environment);
        assert_eq!(secrets.values.borrow().len(), 1);
        secrets.fail_after.set(None);
        let obstacle = root.join("file");
        fs::write(&obstacle, "existing").unwrap();
        let broken = Repository {
            root: &obstacle,
            secrets: &secrets,
        };
        assert!(broken.save(None, sample()).is_err());
        assert_eq!(secrets.values.borrow().len(), 1);
        repo.delete(&first.id).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_or_disabled_secrets_and_safe_exports() {
        let secrets = Memory::default();
        let root = root();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let saved = repo.save(None, sample()).unwrap();
        secrets.values.borrow_mut().clear();
        let mut rows = saved.environment["values"].as_array().unwrap().clone();
        assert!(resolve(rows.clone(), &secrets)
            .unwrap_err()
            .contains("unavailable"));
        rows[1]["disabled"] = json!(true);
        let before = secrets.reads.get();
        assert!(resolve(rows, &secrets).is_ok());
        assert_eq!(secrets.reads.get(), before);
        let target = root.join("export.json");
        export(&target, sample()).unwrap();
        let raw = fs::read_to_string(target).unwrap();
        assert!(!raw.contains("private-token"));
        assert!(repo.load("../../elsewhere").is_err());
        assert!(resolve(
            vec![
                json!({"key":"token","type":"secret","value":"","x-freeman-secret":"other-service"})
            ],
            &secrets
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "opt-in native keychain smoke test; creates and deletes only a unique test credential"]
    fn native_keychain_round_trip() {
        let account = format!("env:{}:{}", Uuid::new_v4(), Uuid::new_v4());
        Keychain
            .set(&account, "freeman-temporary-test-value")
            .unwrap();
        let actual = Keychain.get(&account);
        Keychain.delete(&account).unwrap();
        assert_eq!(actual.unwrap(), "freeman-temporary-test-value");
        assert!(Keychain.get(&account).is_err());
    }
    #[test]
    fn persisted_environment_resolves_at_run_time_and_sends_authenticated_requests() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let root = root();
        let secrets = Memory::default();
        let repo = Repository {
            root: &root,
            secrets: &secrets,
        };
        let saved=repo.save(None,json!({"name":"Keychain-backed local","values":[{"key":"token","type":"secret","value":"demo-token"}]})).unwrap();
        assert!(!fs::read_to_string(repo.path(&saved.id).unwrap())
            .unwrap()
            .contains("demo-token"));
        let loaded = repo.load(&saved.id).unwrap();
        let rows = resolve(loaded["values"].as_array().unwrap().clone(), &secrets).unwrap();
        let project = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut collection = serde_json::to_value(
            crate::importers::bruno::import_bruno_collection(
                &project.join("src-tauri/src/importers/fixtures/inherited"),
            )
            .unwrap(),
        )
        .unwrap();
        collection["variable"][1]["value"] = json!("incorrect-default-token");
        collection["item"][1]["item"][0]["request"]["body"]["raw"] =
            json!("{\"product\":\"edited\",\"quantity\":3}");
        let payload = json!({"collection":collection,"environment":rows});
        let mut child = Command::new("bun")
            .arg("tests/support/run-imported-collection.mjs")
            .current_dir(project)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        repo.delete(&saved.id).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

// Keychain operations run on the blocking pool and serialize with environment
// saves/deletes, so an OS prompt never blocks the webview thread or races cleanup.
#[derive(Default)]
pub struct EnvironmentState(std::sync::Mutex<()>);
async fn with_repository<T, F>(app: tauri::AppHandle, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Repository<'_>) -> Result<T, String> + Send + 'static,
{
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<EnvironmentState>();
        let _guard = state
            .0
            .lock()
            .map_err(|_| "Environment storage is unavailable.".to_string())?;
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "Cannot locate local application data.".to_string())?
            .join("environments");
        operation(Repository {
            root: &root,
            secrets: &Keychain,
        })
    })
    .await
    .map_err(|_| "Environment operation could not complete.".to_string())?
}
#[tauri::command]
pub async fn list_environments(app: tauri::AppHandle) -> Result<Vec<Summary>, String> {
    with_repository(app, |repo| repo.list()).await
}
#[tauri::command]
pub async fn load_saved_environment(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    with_repository(app, move |repo| repo.load(&id)).await
}
#[tauri::command]
pub async fn save_environment(
    app: tauri::AppHandle,
    id: Option<String>,
    environment: Value,
) -> Result<Saved, String> {
    with_repository(app, move |repo| repo.save(id.as_deref(), environment)).await
}
#[tauri::command]
pub async fn delete_environment(app: tauri::AppHandle, id: String) -> Result<Vec<String>, String> {
    with_repository(app, move |repo| repo.delete(&id)).await
}
#[tauri::command]
pub async fn resolve_environment(
    app: tauri::AppHandle,
    rows: Vec<Value>,
) -> Result<Vec<Value>, String> {
    with_repository(app, move |repo| resolve(rows, repo.secrets)).await
}
#[tauri::command]
pub async fn preview_environment(
    app: tauri::AppHandle,
    environment: Value,
) -> Result<Effective, String> {
    with_repository(app, move |repo| repo.effective(&environment)).await
}
#[tauri::command]
pub async fn resolve_environment_document(
    app: tauri::AppHandle,
    environment: Value,
) -> Result<Vec<Value>, String> {
    with_repository(app, move |repo| repo.resolve_document(&environment)).await
}
#[tauri::command]
pub async fn export_environment(
    app: tauri::AppHandle,
    path: String,
    environment: Value,
) -> Result<(), String> {
    with_repository(app, move |repo| {
        let target = Path::new(&path);
        if let Ok(root) = fs::canonicalize(repo.root) {
            let resolved = fs::canonicalize(target).ok().or_else(|| {
                target
                    .parent()
                    .and_then(|parent| fs::canonicalize(parent).ok())
            });
            if resolved.is_some_and(|path| path.starts_with(root)) {
                return Err(
                    "Export to a different directory; saved environments are managed by Freeman."
                        .into(),
                );
            }
        }
        repo.export_document(target, &environment)
    })
    .await
}
