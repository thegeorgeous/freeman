//! Structural reader for Bruno's line-delimited blocks. Text bodies are opaque:
//! their quotes, regular expressions, braces, indentation and blank lines are data.
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct Block {
    pub name: String,
    pub content: String,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct Pair {
    pub key: String,
    pub value: String,
    pub disabled: bool,
    pub annotations: Vec<String>,
}

pub fn blocks(raw: &str) -> Result<Vec<Block>, String> {
    let lines: Vec<&str> = raw.split_inclusive('\n').collect();
    let mut result = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index].trim_end_matches(['\r', '\n']);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
            index += 1;
            continue;
        }
        let Some(open) = trimmed.find('{') else {
            return Err(format!("Line {}: expected a block header", index + 1));
        };
        let name = trimmed[..open].trim();
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'))
        {
            return Err(format!("Line {}: invalid block name", index + 1));
        }
        let rest = trimmed[open + 1..].trim();
        if !rest.is_empty() {
            if let Some(content) = rest.strip_suffix('}') {
                result.push(Block {
                    name: name.into(),
                    content: content.trim().into(),
                    line: index + 1,
                });
                index += 1;
                continue;
            }
            return Err(format!(
                "Line {}: put block contents on following lines",
                index + 1
            ));
        }
        let opening = index;
        let indent = line.len() - line.trim_start().len();
        let dictionary = is_dictionary(name);
        let mut multiline = false;
        index += 1;
        let first = index;
        while index < lines.len() {
            let candidate = lines[index].trim_end_matches(['\r', '\n']);
            let candidate_indent = candidate.len() - candidate.trim_start().len();
            if !multiline && candidate.trim() == "}" && candidate_indent <= indent {
                break;
            }
            if dictionary && lines[index].matches("'''").count() % 2 != 0 {
                multiline = !multiline;
            }
            index += 1;
        }
        if index == lines.len() {
            return Err(format!("Line {}: unclosed block {name}", opening + 1));
        }
        let mut content = lines[first..index].concat();
        // The final line ending belongs to the block delimiter, not its text.
        if content.ends_with('\n') {
            content.pop();
            if content.ends_with('\r') {
                content.pop();
            }
        }
        result.push(Block {
            name: name.into(),
            content,
            line: opening + 1,
        });
        index += 1;
    }
    Ok(result)
}

fn is_dictionary(name: &str) -> bool {
    matches!(
        name,
        "meta"
            | "headers"
            | "query"
            | "get"
            | "post"
            | "put"
            | "patch"
            | "delete"
            | "head"
            | "options"
            | "connect"
            | "trace"
            | "http"
            | "settings"
            | "auth"
            | "vars"
    ) || name.starts_with("auth:")
        || name.starts_with("vars:")
        || name.starts_with("params:")
        || matches!(
            name,
            "body:form-urlencoded" | "body:multipart-form" | "body:file"
        )
}

pub fn pairs(block: &Block) -> Result<Vec<Pair>, String> {
    let lines: Vec<&str> = block.content.lines().collect();
    let mut index = 0;
    let mut annotations = Vec::new();
    let mut result = Vec::new();
    while index < lines.len() {
        let line = lines[index].trim();
        index += 1;
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        if line.starts_with('@') {
            annotations.push(line.into());
            continue;
        }
        let (key, mut value) = split_pair(line).ok_or_else(|| {
            format!(
                "{} line {}: expected key: value",
                block.name,
                block.line + index
            )
        })?;
        let disabled = key.starts_with('~');
        let key = key.strip_prefix('~').unwrap_or(key).trim();
        let key = if key.starts_with('"') {
            serde_json::from_str::<String>(key)
                .map_err(|_| format!("{}: invalid quoted key", block.name))?
        } else {
            key.into()
        };
        let mut owned = String::new();
        if value == "[" {
            let mut values = Vec::new();
            let mut closed = false;
            while index < lines.len() {
                let next = lines[index].trim();
                index += 1;
                if next == "]" {
                    closed = true;
                    break;
                }
                values.push(next);
            }
            if !closed {
                return Err(format!("{}: unclosed list", block.name));
            }
            owned = serde_json::to_string(&values).unwrap();
            value = &owned;
        } else if let Some(after) = value.strip_prefix("'''") {
            if let Some(end) = after.find("'''") {
                owned.push_str(&after[..end]);
                if !after[end + 3..].trim().is_empty() {
                    return Err(format!(
                        "{}: unsupported annotation after multiline value",
                        block.name
                    ));
                }
            } else {
                let mut content = Vec::new();
                if !after.is_empty() {
                    content.push(after);
                }
                let mut closed = false;
                while index < lines.len() {
                    let next = lines[index];
                    index += 1;
                    if next.trim() == "'''" {
                        closed = true;
                        break;
                    }
                    content.push(next.strip_prefix("    ").unwrap_or(next));
                }
                if !closed {
                    return Err(format!("{}: unclosed multiline value", block.name));
                }
                owned = content.join("\n");
            }
            value = &owned;
        }
        if key.is_empty() {
            return Err(format!("{}: empty key", block.name));
        }
        result.push(Pair {
            key,
            value: value.into(),
            disabled,
            annotations: std::mem::take(&mut annotations),
        });
    }
    if !annotations.is_empty() {
        return Err(format!(
            "{}: annotations have no following value",
            block.name
        ));
    }
    Ok(result)
}

fn split_pair(line: &str) -> Option<(&str, &str)> {
    let mut quoted = false;
    let mut escaped = false;
    for (index, character) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' && quoted {
            escaped = true;
            continue;
        }
        if character == '"' {
            quoted = !quoted;
        }
        if character == ':' && !quoted {
            return Some((line[..index].trim(), line[index + 1..].trim()));
        }
    }
    None
}

pub fn value<'a>(pairs: &'a [Pair], key: &str) -> Option<&'a str> {
    pairs
        .iter()
        .rev()
        .find(|p| p.key == key && !p.disabled)
        .map(|p| p.value.as_str())
}

pub fn annotation_description(pair: &Pair) -> Option<String> {
    pair.annotations.iter().find_map(|annotation| {
        let value = annotation
            .strip_prefix("@description(")?
            .strip_suffix(')')?;
        if value.starts_with('"') {
            serde_json::from_str(value).ok()
        } else {
            Some(
                value
                    .trim_matches('\'')
                    .replace("\\'", "'")
                    .replace("\\n", "\n"),
            )
        }
    })
}

pub fn typed_value(pair: &Pair) -> Result<Value, String> {
    let kind = pair.annotations.iter().find_map(|annotation| {
        if ["@string", "@number", "@boolean", "@object"].contains(&annotation.as_str()) {
            Some(annotation[1..].to_string())
        } else {
            annotation
                .strip_prefix("@type(")
                .and_then(|s| s.strip_suffix(')'))
                .map(|s| s.trim_matches(['\'', '"']).to_string())
        }
    });
    match kind.as_deref() {
        None | Some("string") => Ok(Value::String(pair.value.clone())),
        Some("number") => {
            let number: Value = serde_json::from_str(&pair.value)
                .map_err(|_| format!("{}: invalid number", pair.key))?;
            if number.is_number() {
                Ok(number)
            } else {
                Err(format!("{}: invalid number", pair.key))
            }
        }
        Some("boolean") => match pair.value.as_str() {
            "true" => Ok(Value::Bool(true)),
            "false" => Ok(Value::Bool(false)),
            _ => Err(format!("{}: invalid boolean", pair.key)),
        },
        Some("object") => serde_json::from_str(&pair.value)
            .map_err(|_| format!("{}: invalid JSON value", pair.key)),
        Some(kind) => Err(format!("{}: unsupported variable type {kind}", pair.key)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn treats_scripts_and_bodies_as_opaque_text() {
        let raw = "script:pre-request {\n  const broken = '{';\n\n  // }\n  const pattern = /}/;\n}\nbody:json {\n  {\n    \"text\": \"unbalanced {\"\n  }\n}\n";
        let result = blocks(raw).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(
            result[0].content,
            "  const broken = '{';\n\n  // }\n  const pattern = /}/;"
        );
        assert_eq!(
            result[1].content,
            "  {\n    \"text\": \"unbalanced {\"\n  }"
        );
    }
    #[test]
    fn reads_disabled_and_quoted_keys_annotations_and_multiline_values() {
        let raw = "vars:pre-request {\n  @number\n  count: 3\n  ~disabled: missing\n  \"a:b\": value: with colon\n  multiline: '''\n    one\n    }\n    two\n  '''\n}\n";
        let result = pairs(&blocks(raw).unwrap()[0]).unwrap();
        assert_eq!(typed_value(&result[0]).unwrap(), serde_json::json!(3));
        assert!(result[1].disabled);
        assert_eq!(result[2].key, "a:b");
        assert_eq!(result[2].value, "value: with colon");
        assert_eq!(result[3].value, "one\n}\ntwo");
    }
    #[test]
    fn diagnoses_unclosed_blocks_instead_of_discarding_them() {
        assert!(blocks("get {\n  url: https://example.test\n")
            .unwrap_err()
            .contains("unclosed block get"));
    }
}
