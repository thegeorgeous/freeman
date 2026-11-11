use serde_json::Value;
use std::path::Path;

use crate::{
    importers::bruno::import_bruno_collection as import_collection, schema::collection::Collection,
    schema::environment::Environment,
};

#[tauri::command]
pub fn load_collection(path: String) -> Result<Value, String> {
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    validate_collection(&value)?;
    Ok(value)
}

#[tauri::command]
pub fn save_collection(path: String, collection: Value) -> Result<(), String> {
    validate_collection(&collection)?;
    let json = serde_json::to_string_pretty(&collection).map_err(|e| e.to_string())?;
    atomic_write(Path::new(&path), json.as_bytes())
}

#[tauri::command]
pub fn export_collection(
    path: String,
    source_path: Option<String>,
    mut collection: Value,
) -> Result<(), String> {
    if let Some(source) = source_path {
        let source = std::fs::canonicalize(source).map_err(|e| e.to_string())?;
        if std::fs::canonicalize(&path).is_ok_and(|target| target == source) {
            return Err("Choose a different file for the Postman export; the native collection contains your workflows".into());
        }
    }
    if let Some(object) = collection.as_object_mut() {
        object.remove("x-freeman");
    }
    save_collection(path, collection)
}

fn validate_collection(value: &Value) -> Result<(), String> {
    serde_json::from_value::<Collection>(value.clone()).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn load_environment(path: String) -> Result<Value, String> {
    if Path::new(&path).extension().and_then(|extension| extension.to_str()).is_some_and(|extension| extension.eq_ignore_ascii_case("bru")) {
        return crate::importers::bruno_environment::import_bruno_environment(Path::new(&path));
    }
    let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    serde_json::from_value::<Environment>(value.clone()).map_err(|e| e.to_string())?;
    Ok(value)
}

pub(crate) fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path
        .file_name()
        .ok_or("Choose a file, not a directory")?
        .to_string_lossy();
    let temporary = path.with_file_name(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut created = false;
    let result = (|| -> std::io::Result<()> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)] {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        created = true;
        if let Ok(metadata) = std::fs::metadata(path) {
            file.set_permissions(metadata.permissions())?;
        }
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, path)
    })();
    if result.is_err() && created {
        let _ = std::fs::remove_file(&temporary);
    }
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn import_bruno_collection(path: String) -> Result<Collection, String> {
    import_collection(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn save_then_load_preserves_collection() {
        let raw = include_str!("schema/fixtures/sample.postman_collection.json");
        let original: Value = serde_json::from_str(raw).unwrap();
        let collection: Collection = serde_json::from_value(original.clone()).unwrap();

        let mut path = std::env::temp_dir();
        path.push(format!("freeman_test_{}.json", std::process::id()));
        let path_str = path.to_string_lossy().to_string();

        save_collection(path_str.clone(), serde_json::to_value(collection).unwrap()).unwrap();
        let reloaded = load_collection(path_str.clone()).unwrap();
        let reloaded_value = serde_json::to_value(&reloaded).unwrap();

        std::fs::remove_file(&path).ok();
        assert_eq!(original, reloaded_value);
    }

    #[test]
    fn disk_round_trip_preserves_empty_arrays_nulls_and_workflow_extensions() {
        let value = serde_json::json!({"info":{"name":"Empty"},"item":[],"x-freeman":{"version":1,"workflows":[],"future":null}});
        let path = std::env::temp_dir().join(format!("freeman_empty_{}.json", std::process::id()));
        save_collection(path.to_string_lossy().into(), value.clone()).unwrap();
        assert_eq!(
            load_collection(path.to_string_lossy().into()).unwrap(),
            value
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn collection_owned_workflows_survive_disk_save_and_export_is_separate() {
        let original: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/orders.freeman.json")).unwrap();
        let path =
            std::env::temp_dir().join(format!("freeman_workflows_{}.json", std::process::id()));
        let exported = path.with_extension("postman.json");
        let native = path.to_string_lossy().to_string();
        save_collection(native.clone(), original.clone()).unwrap();
        assert_eq!(load_collection(native.clone()).unwrap(), original);
        assert!(export_collection(native.clone(), Some(native.clone()), original.clone()).is_err());
        export_collection(
            exported.to_string_lossy().into(),
            Some(native.clone()),
            original.clone(),
        )
        .unwrap();
        let export = load_collection(exported.to_string_lossy().into()).unwrap();
        assert!(export.get("x-freeman").is_none());
        assert_eq!(export["item"], original["item"]);
        assert_eq!(load_collection(native).unwrap(), original);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(exported).unwrap();
    }
}
