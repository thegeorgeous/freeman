use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Environment {
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<EnvValue>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnvValue {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub value_type: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn environment_round_trips_without_loss() {
        let raw = include_str!("fixtures/sample.postman_environment.json");
        let original: Value = serde_json::from_str(raw).unwrap();
        let env: Environment = serde_json::from_value(original.clone()).unwrap();
        let roundtripped: Value = serde_json::to_value(&env).unwrap();
        assert_eq!(original, roundtripped);
    }
}
