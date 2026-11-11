//! Bruno environments use dictionaries for public variables and an array of
//! secret *names*. Their secret values live outside the .bru file. Imports stay
//! unsaved until the user explicitly adds them to the environment library.
use super::bruno_parser::{self as parser, Block, Pair};
use crate::environments::parse_typed_value;
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::Path};

pub fn import_bruno_environment(path: &Path) -> Result<Value, String> {
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("environment.bru");
    let size = fs::metadata(path)
        .map_err(|_| format!("{filename}: cannot open environment."))?
        .len();
    if size > 1024 * 1024 {
        return Err(format!(
            "{filename}: environment exceeds the 1 MiB import limit."
        ));
    }
    let raw = fs::read_to_string(path)
        .map_err(|_| format!("{filename}: environment must be readable UTF-8 text."))?;
    if raw.len() > 1024 * 1024 {
        return Err(format!(
            "{filename}: environment exceeds the 1 MiB import limit."
        ));
    }
    parse(&raw, filename)
}

pub(crate) fn parse(raw: &str, filename: &str) -> Result<Value, String> {
    let lines: Vec<&str> = raw.split_inclusive('\n').collect();
    let mut index = 0;
    let mut values = vec![];
    let mut names = HashSet::new();
    let mut color = None;
    let mut parent = None;
    while index < lines.len() {
        let line = lines[index].trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            index += 1;
            continue;
        }
        let line_number = index + 1;
        let error = |message: &str| format!("{filename} line {line_number}: {message}");
        if line.starts_with("extends") {
            if parent.is_some() {
                return Err(error("Duplicate parent environment declaration."));
            }
            let reference = if let Some(name) = line.strip_prefix("extends:") {
                index += 1;
                name.trim().to_string()
            } else if let Some(list) = line
                .strip_prefix("extends")
                .and_then(|tail| tail.trim_start().strip_prefix('['))
            {
                let mut list = list.to_string();
                index += 1;
                while !list.trim_end().ends_with(']') && index < lines.len() {
                    list.push('\n');
                    list.push_str(lines[index]);
                    index += 1;
                }
                let Some(contents) = list.trim_end().strip_suffix(']') else {
                    return Err(error("Unclosed parent environment list."));
                };
                let contents = contents.trim();
                if contents.starts_with('"') {
                    serde_json::from_str::<String>(contents).map_err(|_| error("Select exactly one parent environment; multiple parents or malformed names are unsupported."))?
                } else {
                    if contents.contains([',', '[', ']', '"', '\n', '\r']) {
                        return Err(error("Select exactly one parent environment; multiple parents are unsupported."));
                    }
                    contents.to_string()
                }
            } else {
                return Err(error("Malformed parent environment declaration."));
            };
            if reference.trim().is_empty() || reference.contains(['\n', '\r']) {
                return Err(error(
                    "Parent environment name must not be empty or multiline.",
                ));
            }
            parent = Some(reference.trim().to_string());
            continue;
        }
        if line.starts_with("vars:externalsecrets:") {
            return Err(error("External secret providers are not supported. Enter their values as local secret variables instead."));
        }
        if let Some(value) = line.strip_prefix("color:") {
            if color.is_some() {
                return Err(error("Duplicate color metadata."));
            }
            color = Some(value.trim().to_string());
            index += 1;
            continue;
        }
        let secret = line.starts_with("vars:secret");
        let delimiter = if secret { '[' } else { '{' };
        let closing = if secret { ']' } else { '}' };
        let Some(open) = lines[index].find(delimiter) else {
            return Err(error(
                "Unsupported environment section or malformed header.",
            ));
        };
        let expected = if secret { "vars:secret" } else { "vars" };
        if lines[index][..open].trim() != expected {
            return Err(error("Unsupported environment section."));
        }
        let start = index;
        let tail = lines[index][open + 1..].trim();
        let content;
        if let Some(inline) = tail.strip_suffix(closing) {
            content = inline.to_string();
            index += 1;
        } else {
            if !tail.is_empty() {
                return Err(error("Put section contents on following lines."));
            }
            index += 1;
            let first = index;
            let mut multiline = false;
            while index < lines.len() {
                let candidate = lines[index].trim();
                if !multiline && candidate == closing.to_string() {
                    break;
                }
                if lines[index].matches("'''").count() % 2 != 0 {
                    multiline = !multiline;
                }
                index += 1;
            }
            if index == lines.len() {
                return Err(error("Unclosed environment section."));
            }
            content = lines[first..index].concat();
            index += 1;
        }
        // The scanner tracks triple-quoted dictionaries. Reject multiline
        // annotations explicitly rather than misreading their text as variables.
        if content
            .lines()
            .any(|line| line.trim_start().starts_with('@') && line.contains("'''"))
        {
            return Err(error("Multiline annotations are not supported yet."));
        }
        let block = Block {
            name: expected.into(),
            content,
            line: start + 1,
        };
        let pairs = if secret {
            secret_pairs(&block)
        } else {
            parser::pairs(&block)
        }
        .map_err(|_| error("Malformed variable or annotation declaration."))?;
        for pair in pairs {
            if values.len() >= 10000 {
                return Err(error(
                    "Environment exceeds the 10,000 variable import limit.",
                ));
            }
            if !names.insert(pair.key.clone()) {
                return Err(error(&format!(
                    "Duplicate variable name {}. Resolve duplicates before importing.",
                    pair.key
                )));
            }
            let kind = value_kind(&pair).map_err(|message| error(message))?;
            let value = if secret {
                json!("")
            } else {
                parse_typed_value(kind, pair.value.trim()).map_err(|_| {
                    error(&format!(
                        "Variable {} has an unsupported or invalid {kind} value.",
                        pair.key
                    ))
                })?
            };
            let mut row = json!({"key":pair.key,"value":value,"enabled":!pair.disabled,"disabled":pair.disabled,"type":if secret {"secret"} else {"default"},"x-freeman-valueType":kind});
            if let Some(description) = parser::annotation_description(&Pair {
                annotations: pair.annotations.iter().rev().cloned().collect(),
                ..pair.clone()
            }) {
                row["description"] = json!(description);
            }
            if !pair.annotations.is_empty() {
                row["_bruno"] = json!({"annotations":pair.annotations});
            }
            values.push(row);
        }
    }
    let name = Path::new(filename)
        .file_stem()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("Bruno environment");
    let mut provenance = json!({"source":filename});
    if let Some(color) = color {
        provenance["color"] = json!(color);
    }
    // Do not archive raw environment text: a user can later designate any row
    // secret, and raw copies would bypass the library/export sanitization.
    let mut result = json!({"name":name,"values":values,"x-freeman":{"version":1,"import":{"version":1,"format":"bruno-environment","source":filename}},"_bruno":provenance});
    if let Some(parent) = parent {
        result["x-freeman"]["unresolvedParent"] = json!(parent);
    }
    Ok(result)
}

fn value_kind(pair: &Pair) -> Result<&'static str, &'static str> {
    let mut kind = "string";
    for annotation in &pair.annotations {
        match annotation.as_str() {
            "@string" => kind = "string",
            "@number" => kind = "number",
            "@boolean" => kind = "boolean",
            "@object" => kind = "object",
            value if value.starts_with("@description(") && value.ends_with(')') => {
                let argument = &value[13..value.len() - 1];
                if !(argument.starts_with('\'') && argument.ends_with('\'') && argument.len() >= 2)
                    && serde_json::from_str::<String>(argument).is_err()
                {
                    return Err("Malformed description annotation.");
                }
            }
            _ => return Err("Unsupported variable annotation. No values were imported."),
        }
    }
    Ok(kind)
}

fn secret_pairs(block: &Block) -> Result<Vec<Pair>, String> {
    let mut result = vec![];
    let mut annotations = vec![];
    for line in block.content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        if line.starts_with('@') {
            annotations.push(line.to_string());
            continue;
        }
        let entries: Vec<_> = line.split(',').collect();
        for (index, entry) in entries.iter().enumerate() {
            let entry = entry.trim();
            if entry.is_empty() && index + 1 == entries.len() {
                continue;
            }
            let disabled = entry.starts_with('~');
            let key = entry.strip_prefix('~').unwrap_or(entry);
            if key.is_empty()
                || key
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '[' | ']' | '\'' | '"' | '{' | '}'))
            {
                return Err("Malformed secret name.".into());
            }
            result.push(Pair {
                key: key.into(),
                value: String::new(),
                disabled,
                annotations: std::mem::take(&mut annotations),
            });
        }
    }
    if !annotations.is_empty() {
        return Err("Annotation without a secret name.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imported_parent_names_require_explicit_linking_without_reading_siblings() {
        for declaration in [
            "extends: Base",
            "extends [Base]",
            "extends [\n  Base\n]",
            "extends [\"Base, with spaces\"]",
        ] {
            let result = parse(
                &format!("{declaration}\nvars {{\n  count: child\n}}\n"),
                "Local.bru",
            )
            .unwrap();
            assert!(result["x-freeman"]["unresolvedParent"].is_string());
            assert!(result["x-freeman"].get("parentId").is_none());
            assert_eq!(result["values"].as_array().unwrap().len(), 1);
        }
        for declaration in [
            "extends [Base, Other]",
            "extends [\"Base\", \"Other\"]",
            "extends []",
            "extends [Base",
            "extends: Base\nextends: Other",
        ] {
            assert!(parse(&format!("{declaration}\nvars {{}}\n"), "Local.bru").is_err());
        }
    }
    #[test]
    fn imports_typed_disabled_multiline_and_secret_names_without_raw_source() {
        let source="color: #008899\nvars {\n  baseUrl: http://127.0.0.1:3001\n  @number\n  count: 2\n  @boolean\n  enabled: false\n  @object\n  config: '''\n    {\"ids\":[1,2]}\n  '''\n  ~off: {{missing}}\n  text: '''\n    first\n    }\n    last\n  '''\n}\nvars:secret [\n  @description('API credential, entered locally')\n  token,\n  @number\n  ~pin\n]\n";
        let result = parse(source, "Local.bru").unwrap();
        assert_eq!(result["name"], "Local");
        assert_eq!(result["values"][1]["value"], 2);
        assert_eq!(result["values"][2]["value"], false);
        assert_eq!(result["values"][3]["value"], json!({"ids":[1,2]}));
        assert_eq!(result["values"][4]["enabled"], false);
        assert_eq!(result["values"][5]["value"], "first\n}\nlast");
        assert_eq!(result["values"][6]["type"], "secret");
        assert_eq!(result["values"][6]["value"], "");
        assert_eq!(
            result["values"][6]["description"],
            "API credential, entered locally"
        );
        assert_eq!(result["values"][7]["x-freeman-valueType"], "number");
        assert_eq!(result["values"][7]["disabled"], true);
        assert_eq!(result["_bruno"]["color"], "#008899");
        assert!(!serde_json::to_string(&result).unwrap().contains("vars {"));
    }
    #[test]
    fn secret_arrays_support_inline_entries_annotations_and_last_type_wins() {
        let result=parse("vars {}\nvars:secret [one, ~two]\nvars {\n  @string\n  @number\n  @description('old')\n  @description('new')\n  three: 3\n}\n","Inline.bru").unwrap();
        assert_eq!(result["values"].as_array().unwrap().len(), 3);
        assert_eq!(result["values"][1]["key"], "two");
        assert_eq!(result["values"][1]["enabled"], false);
        assert_eq!(result["values"][2]["value"], 3);
        assert_eq!(result["values"][2]["description"], "new");
    }
    #[test]
    fn rejects_unsupported_or_ambiguous_input_without_echoing_values() {
        for source in [
            "extends: \nvars {}",
            "extends [Base, Other]\nvars {}",
            "vars:externalsecrets:provider {\n  token: PRIVATE_SENTINEL\n}\n",
            "vars {\n  @unknown\n  token: PRIVATE_SENTINEL\n}\n",
            "vars {\n  @number\n  token: PRIVATE_SENTINEL\n}\n",
            "vars {\n  @object\n  key: null\n}\n",
            "vars {\n  token: PRIVATE_SENTINEL\n  token: other\n}\n",
            "vars {\n  token: PRIVATE_SENTINEL\n}\nvars:secret [token]\n",
            "vars {\n  token: PRIVATE_SENTINEL\n",
            "script:pre-request {\n  PRIVATE_SENTINEL\n}\n",
            "vars:secret [\n  @number\n]\n",
            "vars:secret [one,,two]",
        ] {
            let error = parse(source, "Broken.bru").unwrap_err();
            assert!(error.starts_with("Broken.bru line "));
            assert!(!error.contains("PRIVATE_SENTINEL"));
        }
    }
    #[test]
    fn command_imports_a_file_without_mutating_it_or_reading_adjacent_files() {
        let path =
            std::env::temp_dir().join(format!("freeman-bruno-env-{}.BRU", uuid::Uuid::new_v4()));
        let raw = "vars {\n  @number\n  count: 2\n}\nvars:secret [token, ~unused]\n";
        fs::write(&path, raw).unwrap();
        let result = crate::commands::load_environment(path.to_string_lossy().into()).unwrap();
        assert_eq!(result["values"][0]["value"], 2);
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        fs::remove_file(path).unwrap();
    }
}
