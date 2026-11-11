use super::bruno_parser::{self as parser, Block, Pair};
use crate::schema::collection::{Collection, Info, Item, Request, RequestObject, Url, UrlObject};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Default)]
struct Import {
    root: PathBuf,
    sources: Vec<Value>,
    warnings: Vec<Value>,
    bytes: usize,
    ignores: Vec<String>,
}
impl Import {
    fn excluded(&self, path: &Path) -> bool {
        let relative = self.relative(path);
        relative.split('/').any(|part| {
            matches!(part, ".git" | "node_modules" | ".freeman" | ".env")
                || part.starts_with(".env.")
        }) || relative == "mocks"
            || relative.starts_with("mocks/")
            || self.ignores.iter().any(|entry| {
                !entry.is_empty()
                    && (relative == *entry
                        || relative
                            .strip_prefix(entry)
                            .is_some_and(|rest| rest.starts_with('/')))
            })
    }
    fn scope_blocks(&mut self, path: &Path) -> Result<Option<Vec<Block>>, String> {
        if self.excluded(path) {
            return Ok(None);
        }
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                self.warn(path, "file", "Symbolic link skipped.", false);
                Ok(None)
            }
            Ok(_) => self.blocks(path).map(Some),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("{}: {error}", self.relative(path))),
        }
    }
    fn relative(&self, path: &Path) -> String {
        path.strip_prefix(&self.root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/")
    }
    fn read(&mut self, path: &Path) -> Result<String, String> {
        let size = fs::metadata(path)
            .map_err(|e| format!("{}: {e}", path.display()))?
            .len();
        if size > 8 * 1024 * 1024 || self.bytes as u64 + size > 32 * 1024 * 1024 {
            return Err(
                "Bruno source archive exceeds the import limit (8 MiB per file, 32 MiB total)."
                    .into(),
            );
        }
        let raw = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        self.bytes += raw.len();
        self.sources
            .push(json!({"path":self.relative(path),"content":raw}));
        Ok(raw)
    }
    fn warn(&mut self, path: &Path, block: &str, message: impl Into<String>, runtime: bool) {
        self.warnings.push(json!({"path":self.relative(path),"block":block,"message":message.into(),"runtime":runtime}));
    }
    fn dictionary(&mut self, path: &Path, block: &Block) -> Vec<Pair> {
        match parser::pairs(block) {
            Ok(pairs) => pairs,
            Err(error) => {
                self.warn(
                    path,
                    &block.name,
                    format!("{error}. Original block retained in source archive."),
                    block.name != "meta",
                );
                vec![]
            }
        }
    }
    fn blocks(&mut self, path: &Path) -> Result<Vec<Block>, String> {
        let raw = self.read(path)?;
        parser::blocks(&raw).map_err(|error| format!("{}: {error}", self.relative(path)))
    }
}

pub fn import_bruno_collection(path: &Path) -> Result<Collection, String> {
    if !path.is_dir() {
        return Err(format!(
            "Bruno collection directory not found: {}",
            path.display()
        ));
    }
    let mut import = Import {
        root: path.to_path_buf(),
        ..Default::default()
    };
    let metadata_path = path.join("bruno.json");
    if fs::symlink_metadata(&metadata_path).is_ok_and(|metadata| metadata.file_type().is_symlink())
    {
        return Err("bruno.json: collection metadata must not be a symbolic link.".into());
    }
    let metadata: Value = if metadata_path.exists() {
        serde_json::from_str(&import.read(&metadata_path)?)
            .map_err(|e| format!("bruno.json: {e}"))?
    } else {
        json!({})
    };
    let mut name = metadata["name"]
        .as_str()
        .unwrap_or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Bruno Collection")
        })
        .to_string();
    import.ignores = match metadata.get("ignore") {
        None => vec![],
        Some(Value::Array(entries)) => entries
            .iter()
            .map(|entry| {
                entry
                    .as_str()
                    .map(|entry| entry.replace('\\', "/"))
                    .ok_or_else(|| "bruno.json: ignore entries must be strings.".to_string())
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err("bruno.json: ignore must be an array of strings.".into()),
    };
    let mut extra = Map::from_iter([("_bruno".into(), metadata.clone())]);
    let mut scope_headers = vec![];
    let scope_path = path.join("collection.bru");
    if let Some(blocks) = import.scope_blocks(&scope_path)? {
        let mut scope = map_scope(&mut import, &scope_path, &blocks, None);
        if let Some(n) = scope.name {
            name = n;
        }
        scope_headers = scope.headers;
        // Keep bruno.json metadata intact; the collection scope source is already
        // identified by its archived collection.bru path.
        scope.extra.remove("_bruno");
        extra.extend(scope.extra);
    }
    let item = read_directory(&mut import, path, &scope_headers)?;
    extra.insert("x-freeman".into(),json!({"version":1,"workflows":[],"import":{"version":1,"format":"bruno","sources":import.sources,"warnings":import.warnings}}));
    Ok(Collection {
        info: Info {
            name,
            extra: Map::from_iter([(
                "schema".into(),
                json!("https://schema.getpostman.com/json/collection/v2.1.0/collection.json"),
            )]),
        },
        item,
        extra,
    })
}

#[derive(Default)]
struct Scope {
    name: Option<String>,
    seq: Option<f64>,
    headers: Vec<Value>,
    extra: Map<String, Value>,
}

fn rows(import: &mut Import, path: &Path, block: &Block, typed: bool) -> Vec<Value> {
    import
        .dictionary(path, block)
        .into_iter()
        .map(|pair| {
            let value = if typed {
                match parser::typed_value(&pair) {
                    Ok(value) => value,
                    Err(error) => {
                        import.warn(path, &block.name, error, true);
                        json!(pair.value)
                    }
                }
            } else {
                json!(pair.value)
            };
            let mut row = json!({"key":pair.key,"value":value,"disabled":pair.disabled});
            if let Some(description) = parser::annotation_description(&pair) {
                row["description"] = json!(description);
            }
            row
        })
        .collect()
}

fn auth(import: &mut Import, path: &Path, blocks: &[Block], mode: &str) -> Option<Value> {
    let mode = mode.trim();
    if mode == "inherit" || mode.is_empty() {
        return None;
    }
    if mode == "none" || mode == "noauth" {
        return Some(json!({"type":"noauth"}));
    }
    let active = blocks
        .iter()
        .find(|block| block.name == format!("auth:{mode}"));
    let mut entries = active
        .map(|block| rows(import, path, block, false))
        .unwrap_or_default();
    if !matches!(mode, "basic" | "bearer" | "apikey") {
        import.warn(
            path,
            "auth",
            format!("Authorization type {mode} is retained but cannot run in Freeman."),
            true,
        );
    } else if active.is_none() {
        import.warn(
            path,
            "auth",
            format!("Missing auth:{mode} configuration."),
            true,
        );
    }
    for entry in &mut entries {
        if mode == "apikey" && entry["key"] == "placement" {
            entry["key"] = json!("in");
        }
        entry["type"] = json!("string");
    }
    let mut result = json!({"type":mode});
    result[mode] = json!(entries);
    Some(result)
}

fn map_scope(
    import: &mut Import,
    path: &Path,
    blocks: &[Block],
    request_mode: Option<&str>,
) -> Scope {
    let mut result = Scope::default();
    result
        .extra
        .insert("_bruno".into(), json!({"source":import.relative(path)}));
    let mut mode = request_mode.map(str::to_string);
    let mut events = vec![];
    for block in blocks {
        match block.name.as_str() {
            "meta" => {
                let pairs = import.dictionary(path,block);
                result.name = parser::value(&pairs,"name").map(str::to_string);
                result.seq = parser::value(&pairs,"seq").and_then(|s|s.parse::<f64>().ok()).filter(|n|n.is_finite());
            }
            "auth" => { let pairs = import.dictionary(path,block); mode = parser::value(&pairs,"mode").map(str::to_string); }
            "headers" => result.headers.extend(rows(import,path,block,false)),
            "vars" | "vars:pre-request" => {
                let values = rows(import,path,block,true);
                result.extra.entry("variable").or_insert_with(||json!([])).as_array_mut().unwrap().extend(values);
            }
            "docs" => { result.extra.insert("description".into(),json!(block.content)); }
            "script:pre-request" | "script:post-response" | "tests" => {
                events.push(json!({"listen":if block.name == "script:pre-request" {"prerequest"} else {"test"},"script":{"type":"text/javascript","exec":block.content.lines().collect::<Vec<_>>()}}));
                import.warn(path,&block.name,"Script preserved. Requests in this scope cannot run until the script is explicitly removed or disabled.",true);
            }
            "query" | "params:query" | "params:path" if request_mode.is_none() => import.warn(path,&block.name,"Scope parameters retained in source archive; add them to individual endpoints before running.",true),
            name if name.starts_with("auth:") || is_http(name) || name.starts_with("body") || name.starts_with("params:") || name == "query" => {}
            name => import.warn(path,name,"Block preserved in source archive; its behavior is not translated.",true),
        }
    }
    if let Some(value) = mode.and_then(|mode| auth(import, path, blocks, &mode)) {
        result.extra.insert("auth".into(), value);
    }
    if !events.is_empty() {
        result.extra.insert("event".into(), json!(events));
    }
    result
}

fn merge_headers(parent: &[Value], local: &[Value]) -> Vec<Value> {
    let mut merged = parent.to_vec();
    for row in local {
        let key = row["key"].as_str().unwrap_or("");
        merged.retain(|old| !old["key"].as_str().unwrap_or("").eq_ignore_ascii_case(key));
        merged.push(row.clone());
    }
    merged
}

fn read_directory(
    import: &mut Import,
    path: &Path,
    headers: &[Value],
) -> Result<Vec<Item>, String> {
    let mut entries = fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    entries.sort_by_key(|entry| entry.file_name());
    let mut items = vec![];
    for entry in entries {
        let child = entry.path();
        let filename = entry.file_name().to_string_lossy().to_string();
        if import.excluded(&child)
            || matches!(
                filename.as_str(),
                ".git"
                    | "node_modules"
                    | ".freeman"
                    | "bruno.json"
                    | "collection.bru"
                    | "folder.bru"
            )
        {
            continue;
        }
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            import.warn(&child, "file", "Symbolic link skipped.", false);
            continue;
        }
        if kind.is_dir() && filename == "environments" {
            archive_environments(import, &child)?;
            import.warn(&child,"environment","Environment sources retained. Use Load environment to select a .bru file, then save it to the shared library. Collection import does not select an environment automatically.",false);
        } else if kind.is_dir() {
            let scope_file = child.join("folder.bru");
            let scope = if let Some(blocks) = import.scope_blocks(&scope_file)? {
                map_scope(import, &scope_file, &blocks, None)
            } else {
                Scope::default()
            };
            let nested = read_directory(import, &child, &merge_headers(headers, &scope.headers))?;
            items.push((
                scope.seq,
                filename.clone(),
                Item {
                    name: Some(scope.name.unwrap_or(filename)),
                    item: Some(nested),
                    request: None,
                    extra: scope.extra,
                },
            ));
        } else if child.extension().and_then(|s| s.to_str()) == Some("bru") {
            let (seq, item) = parse_request(import, &child, headers)?;
            items.push((seq, filename, item));
        }
    }
    items.sort_by(|a, b| {
        a.0.unwrap_or(f64::INFINITY)
            .total_cmp(&b.0.unwrap_or(f64::INFINITY))
            .then_with(|| a.1.cmp(&b.1))
    });
    Ok(items.into_iter().map(|(_, _, item)| item).collect())
}

fn archive_environments(import: &mut Import, path: &Path) -> Result<(), String> {
    let mut entries = fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if import.excluded(&entry.path()) {
            continue;
        }
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            import.warn(&entry.path(), "file", "Symbolic link skipped.", false);
        } else if kind.is_dir() {
            archive_environments(import, &entry.path())?;
        } else if kind.is_file() && entry.path().extension().and_then(|s| s.to_str()) == Some("bru")
        {
            import.read(&entry.path())?;
        }
    }
    Ok(())
}
fn is_http(name: &str) -> bool {
    matches!(
        name,
        "get"
            | "post"
            | "put"
            | "patch"
            | "delete"
            | "head"
            | "options"
            | "connect"
            | "trace"
            | "http"
    )
}

fn parse_request(
    import: &mut Import,
    path: &Path,
    headers: &[Value],
) -> Result<(Option<f64>, Item), String> {
    let blocks = import.blocks(path)?;
    let http = blocks
        .iter()
        .find(|block| is_http(&block.name))
        .ok_or_else(|| format!("{}: missing HTTP request block", import.relative(path)))?;
    let pairs = import.dictionary(path, http);
    for pair in &pairs {
        if !matches!(pair.key.as_str(), "url" | "method" | "auth" | "body") {
            import.warn(
                path,
                &http.name,
                format!(
                    "Request option {} retained in source archive; its behavior is not translated.",
                    pair.key
                ),
                true,
            );
        }
    }
    let url = parser::value(&pairs, "url")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("{}: missing request URL", import.relative(path)))?;
    let method = if http.name == "http" {
        parser::value(&pairs, "method")
            .unwrap_or("GET")
            .to_ascii_uppercase()
    } else {
        http.name.to_ascii_uppercase()
    };
    let mut scope = map_scope(
        import,
        path,
        &blocks,
        Some(parser::value(&pairs, "auth").unwrap_or("none")),
    );
    let mut extra = Map::new();
    if let Some(auth) = scope.extra.remove("auth") {
        extra.insert("auth".into(), auth);
    }
    let merged = merge_headers(headers, &scope.headers);
    if !merged.is_empty() {
        extra.insert("header".into(), json!(merged));
    }
    let mut url_extra = Map::new();
    let active_body = parser::value(&pairs, "body");
    for block in &blocks {
        if block.name.starts_with("body")
            && active_body.is_some_and(|mode| {
                mode == "none"
                    || (block.name != "body" && block.name.strip_prefix("body:") != Some(mode))
            })
        {
            continue;
        }
        match block.name.as_str() {
            "params:query" | "query" => {
                url_extra.insert("query".into(), json!(rows(import, path, block, false)));
            }
            "params:path" => {
                url_extra.insert("variable".into(), json!(rows(import, path, block, false)));
            }
            "body:json" | "body:text" | "body:xml" | "body:sparql" | "body" => {
                let language = block.name.strip_prefix("body:").unwrap_or("json");
                let raw = if block.name == "body" {
                    block
                        .content
                        .trim_start()
                        .strip_prefix("json\n")
                        .unwrap_or(&block.content)
                } else {
                    &block.content
                };
                extra.insert(
                    "body".into(),
                    json!({"mode":"raw","raw":raw,"options":{"raw":{"language":language}}}),
                );
            }
            "body:form-urlencoded" => {
                extra.insert(
                    "body".into(),
                    json!({"mode":"urlencoded","urlencoded":rows(import,path,block,false)}),
                );
            }
            name if name.starts_with("body:") => {
                import.warn(
                    path,
                    name,
                    "Body format preserved but not supported by the request runner.",
                    true,
                );
                extra.insert("body".into(), json!({"mode":name,"_bruno":block.content}));
            }
            _ => {}
        }
    }
    // Explicit query rows are authoritative in Bruno. If only path parameters
    // exist, keep the original URL query untouched.
    let url = if url_extra.is_empty() {
        Url::Raw(url.into())
    } else {
        Url::Structured(UrlObject {
            raw: Some(url.into()),
            extra: url_extra,
        })
    };
    Ok((
        scope.seq,
        Item {
            name: Some(scope.name.unwrap_or_else(|| {
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into()
            })),
            item: None,
            request: Some(Request::Full(RequestObject {
                method: Some(method),
                url: Some(url),
                extra,
            })),
            extra: scope.extra,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("freeman-bruno-ignore-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn write(&self, relative: &str, text: &str) {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn ignore_entries_match_literal_root_relative_paths_and_descendants() {
        let import = Import {
            root: PathBuf::from("collection"),
            ignores: vec![
                "hidden".into(),
                "Orders/private.bru".into(),
                "".into(),
                "*.bru".into(),
                "!keep".into(),
                "trailing/".into(),
            ],
            ..Default::default()
        };
        for path in [
            "hidden",
            "hidden/nested/request.bru",
            "Orders/private.bru",
            "*.bru",
            "!keep/request.bru",
            "nested/.git/file.bru",
            "nested/node_modules/file.bru",
            "nested/.freeman/file.bru",
            "mocks/request.bru",
            "nested/.env.local/file.bru",
        ] {
            assert!(import.excluded(&import.root.join(path)), "{path}");
        }
        for path in [
            "hidden-copy/request.bru",
            "nested/hidden/request.bru",
            "Hidden/request.bru",
            "Orders/private.bru-copy",
            "normal.bru",
            "keep/request.bru",
            "trailing/request.bru",
            "nested/mocks/request.bru",
            "mocks-copy/request.bru",
            "request.bru",
        ] {
            assert!(!import.excluded(&import.root.join(path)), "{path}");
        }
    }
    #[test]
    fn excluded_sources_are_not_read_or_archived_and_native_roundtrip_preserves_retained_sources() {
        let dir = TestDirectory::new();
        let metadata = json!({"name":"Ignore example","ignore":["hidden", "Orders\\private.bru", "Orders/folder.bru", "collection.bru", "environments/private.bru"]});
        dir.write("bruno.json", &metadata.to_string());
        // Invalid UTF-8 ensures excluded sources are never even read, including scopes.
        for path in [
            "hidden/request.bru",
            "Orders/private.bru",
            "Orders/folder.bru",
            "collection.bru",
            "environments/private.bru",
            "environments/.git/private.bru",
            ".git/private.bru",
            "mocks/private.bru",
            "Orders/.env.local/private.bru",
        ] {
            dir.write(path, "");
            fs::write(dir.0.join(path), [0xff]).unwrap();
        }
        let request = "get {\n  url: http://localhost:3001/orders\n}\n";
        for path in [
            "Orders/visible.bru",
            "hidden-copy/visible.bru",
            "Orders/mocks/visible.bru",
        ] {
            dir.write(path, request);
        }
        dir.write(
            "environments/local.bru",
            "vars {\n  baseUrl: http://localhost:3001\n}\n",
        );
        let imported = serde_json::to_value(import_bruno_collection(&dir.0).unwrap()).unwrap();
        assert_eq!(
            imported["_bruno"], metadata,
            "keep original backslash spelling"
        );
        assert_eq!(imported["item"][0]["item"].as_array().unwrap().len(), 2);
        let sources = imported["x-freeman"]["import"]["sources"]
            .as_array()
            .unwrap();
        let mut paths: Vec<_> = sources
            .iter()
            .map(|source| source["path"].as_str().unwrap())
            .collect();
        paths.sort();
        assert_eq!(
            paths,
            [
                "Orders/mocks/visible.bru",
                "Orders/visible.bru",
                "bruno.json",
                "environments/local.bru",
                "hidden-copy/visible.bru"
            ]
        );
        for source in sources {
            assert_eq!(
                source["content"],
                fs::read_to_string(dir.0.join(source["path"].as_str().unwrap())).unwrap()
            );
        }
        assert!(!imported["x-freeman"]["import"]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warning| warning["block"] == "ignore"));
        let target = dir.0.join("saved.json").to_string_lossy().to_string();
        crate::commands::save_collection(target.clone(), imported.clone()).unwrap();
        assert_eq!(crate::commands::load_collection(target).unwrap(), imported);
    }
    #[test]
    fn malformed_ignore_metadata_fails_import_with_a_specific_error() {
        let dir = TestDirectory::new();
        for ignore in [json!(null), json!("hidden"), json!(["hidden", 2])] {
            dir.write("bruno.json", &json!({"ignore":ignore}).to_string());
            let error = import_bruno_collection(&dir.0).err().unwrap();
            assert!(error.starts_with("bruno.json: ignore"), "{error}");
        }
    }
    #[cfg(unix)]
    #[test]
    fn symbolic_scope_request_and_environment_links_are_not_followed() {
        use std::os::unix::fs::symlink;
        let dir = TestDirectory::new();
        let outside = TestDirectory::new();
        outside.write("invalid.bru", "This cannot be parsed as Bruno");
        dir.write("bruno.json", "{}");
        dir.write(
            "Orders/visible.bru",
            "get {\n  url: http://localhost:3001/orders\n}\n",
        );
        fs::create_dir(dir.0.join("environments")).unwrap();
        for path in [
            "collection.bru",
            "Orders/folder.bru",
            "linked.bru",
            "environments/linked.bru",
        ] {
            symlink(outside.0.join("invalid.bru"), dir.0.join(path)).unwrap();
        }
        symlink(&outside.0, dir.0.join("linked-directory")).unwrap();
        let imported = serde_json::to_value(import_bruno_collection(&dir.0).unwrap()).unwrap();
        assert_eq!(
            imported["x-freeman"]["import"]["sources"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(imported["item"].as_array().unwrap().len(), 1);
        assert_eq!(imported["item"][0]["item"].as_array().unwrap().len(), 1);
        fs::remove_file(dir.0.join("bruno.json")).unwrap();
        symlink(outside.0.join("invalid.bru"), dir.0.join("bruno.json")).unwrap();
        assert!(import_bruno_collection(&dir.0)
            .err()
            .unwrap()
            .contains("metadata must not be a symbolic link"));
    }
    #[test]
    fn scripted_bruno_example_converts_and_executes_after_native_save_reload() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let original = serde_json::to_value(
            import_bruno_collection(&root.join("examples/bruno/orders-scripts")).unwrap(),
        )
        .unwrap();
        let bridge = |mode: &str, value: &Value| {
            let mut child = Command::new("bun")
                .args(["tests/support/run-script-migration.mjs", mode])
                .current_dir(&root)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(&serde_json::to_vec(value).unwrap())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        let converted: Value = serde_json::from_slice(&bridge("convert", &original)).unwrap();
        assert_eq!(converted["item"][0]["event"], original["item"][0]["event"]);
        assert_eq!(
            converted["x-freeman"]["import"],
            original["x-freeman"]["import"]
        );
        let path = std::env::temp_dir().join(format!(
            "freeman-script-roundtrip-{}.json",
            std::process::id()
        ));
        crate::commands::save_collection(path.to_string_lossy().into(), converted.clone()).unwrap();
        let reloaded = crate::commands::load_collection(path.to_string_lossy().into()).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(reloaded, converted);
        bridge("execute", &reloaded);
    }
    #[test]
    fn inherited_scopes_order_and_sources_survive_edit_save_reload() {
        let path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/importers/fixtures/inherited");
        let mut collection = serde_json::to_value(import_bruno_collection(&path).unwrap()).unwrap();
        assert_eq!(collection["item"][0]["name"], "Login");
        assert_eq!(collection["item"][0]["request"]["auth"]["type"], "noauth");
        assert_eq!(collection["auth"]["type"], "bearer");
        assert_eq!(collection["_bruno"]["future"]["keep"], true);
        assert_eq!(collection["variable"][2]["value"], 2);
        assert_eq!(collection["variable"][3]["disabled"], true);
        let folder = &collection["item"][1];
        assert_eq!(folder["name"], "Orders");
        assert_eq!(folder["variable"][0]["description"], "Order product");
        assert_eq!(folder["item"][0]["name"], "Create order");
        assert_eq!(folder["item"][1]["name"], "Get order");
        let headers = folder["item"][0]["request"]["header"].as_array().unwrap();
        assert!(headers
            .iter()
            .any(|row| row["key"] == "X-Override" && row["value"] == "request"));
        assert!(headers
            .iter()
            .any(|row| row["key"] == "X-Collection" && row["disabled"] == true));
        assert_eq!(
            folder["item"][1]["request"]["url"]["query"][1]["disabled"],
            true
        );
        let sources = collection["x-freeman"]["import"]["sources"]
            .as_array()
            .unwrap();
        assert_eq!(sources.len(), 7);
        for source in sources {
            assert_eq!(
                source["content"],
                fs::read_to_string(path.join(source["path"].as_str().unwrap())).unwrap()
            );
        }
        assert_eq!(
            collection["item"].as_array().unwrap().len(),
            2,
            "scope and environment files are not endpoints"
        );
        let original_archive = collection["x-freeman"].clone();
        collection["item"][1]["item"][0]["request"]["body"]["raw"] =
            json!("{\"product\":\"edited\",\"quantity\":3}");
        let target = std::env::temp_dir().join(format!(
            "freeman-import-roundtrip-{}.json",
            std::process::id()
        ));
        let target_string = target.to_string_lossy().to_string();
        crate::commands::save_collection(target_string.clone(), collection.clone()).unwrap();
        let reloaded = crate::commands::load_collection(target_string).unwrap();
        assert_eq!(reloaded, collection);
        assert_eq!(reloaded["x-freeman"], original_archive);
        fs::remove_file(target).unwrap();
    }
    #[test]
    fn imported_collection_executes_after_edit_save_and_reload() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let source = root.join("src-tauri/src/importers/fixtures/inherited");
        let mut value = serde_json::to_value(import_bruno_collection(&source).unwrap()).unwrap();
        value["item"][1]["item"][0]["request"]["body"]["raw"] =
            json!("{\"product\":\"edited\",\"quantity\":3}");
        let path = std::env::temp_dir().join(format!(
            "freeman-import-execute-{}.json",
            std::process::id()
        ));
        crate::commands::save_collection(path.to_string_lossy().into(), value).unwrap();
        let reloaded = crate::commands::load_collection(path.to_string_lossy().into()).unwrap();
        fs::remove_file(path).unwrap();
        let mut child = Command::new("bun")
            .arg("tests/support/run-imported-collection.mjs")
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("Bun is required for the import execution test");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&reloaded).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    #[test]
    fn translates_active_auth_and_reports_untranslated_behavior() {
        let mut import = Import::default();
        let path = Path::new("request.bru");
        let blocks = parser::blocks("auth:basic {\n  username: {{user}}\n  password: p:a:ss\n}\nauth:apikey {\n  key: api-key\n  value: {{secret}}\n  placement: query\n}\nsettings {\n  followRedirects: true\n}\nscript:post-response {\n  const text = '{';\n\n  console.log(text);\n}\n").unwrap();
        assert_eq!(
            auth(&mut import, path, &blocks, "basic").unwrap()["basic"][1]["value"],
            "p:a:ss"
        );
        assert_eq!(
            auth(&mut import, path, &blocks, "apikey").unwrap()["apikey"][2]["key"],
            "in"
        );
        assert!(auth(&mut import, path, &blocks, "inherit").is_none());
        assert_eq!(
            auth(&mut import, path, &blocks, "none").unwrap()["type"],
            "noauth"
        );
        let scope = map_scope(&mut import, path, &blocks, Some("basic"));
        assert_eq!(scope.extra["auth"]["type"], "basic");
        assert_eq!(
            scope.extra["event"][0]["script"]["exec"][0],
            "  const text = '{';"
        );
        assert!(import
            .warnings
            .iter()
            .any(|w| w["block"] == "settings" && w["runtime"] == true));
        assert!(import
            .warnings
            .iter()
            .any(|w| w["block"] == "script:post-response"));
    }
    #[test]
    fn shipped_bruno_example_imports_json_body_and_nested_endpoints() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../examples/bruno/orders");
        let collection = import_bruno_collection(&path).unwrap();
        assert_eq!(collection.info.name, "Orders demo (Bruno)");
        assert_eq!(collection.item.len(), 2, "ignored drafts are not imported");
        assert!(!collection.extra["x-freeman"]["import"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .any(|source| source["path"]
                .as_str()
                .unwrap()
                .starts_with("private-drafts/")));
        assert_eq!(collection.extra["auth"]["type"], "bearer");
        assert_eq!(collection.extra["variable"][0]["key"], "baseUrl");
        let orders = collection
            .item
            .iter()
            .find(|item| item.name.as_deref() == Some("Orders"))
            .unwrap()
            .item
            .as_ref()
            .unwrap();
        assert_eq!(orders.len(), 4);
        let create = orders
            .iter()
            .find(|item| item.name.as_deref() == Some("Create order"))
            .unwrap();
        let Request::Full(request) = create.request.as_ref().unwrap() else {
            panic!()
        };
        assert!(
            request.extra.get("auth").is_none(),
            "Create order inherits scope auth"
        );
        assert_eq!(request.extra["body"]["options"]["raw"]["language"], "json");
        assert_eq!(
            serde_json::from_str::<Value>(request.extra["body"]["raw"].as_str().unwrap()).unwrap(),
            json!({"product":"coffee beans","quantity":2})
        );
    }
    #[test]
    fn scripts_belong_to_items_and_source_is_lossless() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/importers/fixtures/sample-collection");
        let collection = import_bruno_collection(&path).unwrap();
        let folder = collection
            .item
            .iter()
            .find(|item| item.name.as_deref() == Some("folder"))
            .unwrap();
        let login = &folder.item.as_ref().unwrap()[0];
        assert_eq!(login.extra["event"][0]["listen"], "prerequest");
        assert_eq!(
            login.extra["event"][0]["script"]["exec"][0],
            "  console.log('before request')"
        );
        let sources = collection.extra["x-freeman"]["import"]["sources"]
            .as_array()
            .unwrap();
        assert!(sources.iter().any(|s| s["path"] == "folder/login.bru"
            && s["content"].as_str()
                == Some(
                    fs::read_to_string(path.join("folder/login.bru"))
                        .unwrap()
                        .as_str()
                )));
    }
}
