use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::watch;

const MAX_BODY: usize = 2 * 1024 * 1024;

#[derive(Default)]
pub struct HttpState(pub Mutex<HashMap<String, watch::Sender<bool>>>);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
}
fn default_timeout() -> u64 {
    30_000
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub elapsed_ms: u128,
    pub size: usize,
    pub truncated: bool,
}

async fn execute(request: HttpRequest) -> Result<HttpResponse, String> {
    let url = reqwest::Url::parse(&request.url).map_err(|_| "Invalid request URL")?;
    if !["http", "https"].contains(&url.scheme()) || url.host().is_none() {
        return Err("Only absolute HTTP and HTTPS URLs can be sent".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Use Authorization instead of credentials in the URL".into());
    }
    if !(1..=120_000).contains(&request.timeout_ms) {
        return Err("Timeout must be between 1 and 120000 ms".into());
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| "Invalid HTTP method")?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(request.timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|e| e.to_string())?;
    let mut outgoing = client.request(method, url);
    for (key, value) in request.headers {
        let key = reqwest::header::HeaderName::from_bytes(key.as_bytes())
            .map_err(|_| "Invalid header name")?;
        let value =
            reqwest::header::HeaderValue::from_str(&value).map_err(|_| "Invalid header value")?;
        outgoing = outgoing.header(key, value);
    }
    if let Some(body) = request.body {
        outgoing = outgoing.body(body);
    }
    let started = Instant::now();
    let mut response = outgoing.send().await.map_err(|e| transport_error(&e))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .map(|(k, v)| {
            (
                k.to_string(),
                String::from_utf8_lossy(v.as_bytes()).into_owned(),
            )
        })
        .collect();
    let mut bytes = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = response.chunk().await.map_err(|e| transport_error(&e))? {
        let remaining = MAX_BODY - bytes.len();
        bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if chunk.len() > remaining {
            truncated = true;
            break;
        }
    }
    Ok(HttpResponse {
        status,
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        elapsed_ms: started.elapsed().as_millis(),
        size: bytes.len(),
        truncated,
    })
}

// Do not reflect request URLs or header values (which may contain secrets) in errors.
fn transport_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "Request timed out".into()
    } else if error.is_connect() {
        "Could not connect to the server (check the URL, network, and TLS certificate)".into()
    } else {
        "HTTP transport failed while sending or reading the response".into()
    }
}

#[tauri::command]
pub async fn send_request(
    id: String,
    request: HttpRequest,
    state: tauri::State<'_, HttpState>,
) -> Result<HttpResponse, String> {
    send_with_state(id, request, &state).await
}

pub(crate) async fn send_with_state(
    id: String,
    request: HttpRequest,
    state: &HttpState,
) -> Result<HttpResponse, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("Invalid run ID".into());
    }
    let mut receiver = {
        let mut runs = state.0.lock().map_err(|_| "Run state unavailable")?;
        let sender = runs
            .entry(id.clone())
            .or_insert_with(|| watch::channel(false).0);
        if sender.receiver_count() > 0 {
            return Err("Run ID is already active".into());
        }
        sender.subscribe()
    };
    let result = if *receiver.borrow() {
        Err("Cancelled".into())
    } else {
        tokio::select! {
            biased;
            _ = receiver.changed() => Err("Cancelled".into()),
            result = execute(request) => result,
        }
    };
    state
        .0
        .lock()
        .map_err(|_| "Run state unavailable")?
        .remove(&id);
    result
}

#[tauri::command]
pub fn cancel_request(id: String, state: tauri::State<'_, HttpState>) -> Result<(), String> {
    cancel_with_state(id, &state)
}

fn cancel_with_state(id: String, state: &HttpState) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 {
        return Err("Invalid run ID".into());
    }
    let mut runs = state.0.lock().map_err(|_| "Run state unavailable")?;
    if runs.len() >= 256 {
        runs.retain(|_, sender| sender.receiver_count() > 0);
        if runs.len() >= 256 && !runs.contains_key(&id) {
            return Err("Too many active runs".into());
        }
    }
    let sender = runs.entry(id).or_insert_with(|| watch::channel(false).0);
    sender.send_replace(true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    fn server(response: impl Into<String>) -> (String, std::thread::JoinHandle<String>) {
        let response = response.into();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut received = vec![];
            let mut buffer = [0u8; 2048];
            loop {
                let n = stream.read(&mut buffer).unwrap();
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&buffer[..n]);
                if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&received[..end]);
                    let length = head
                        .lines()
                        .find_map(|line| {
                            line.to_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|s| s.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if received.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            let _ = stream.write_all(response.as_bytes());
            String::from_utf8(received).unwrap()
        });
        (address, handle)
    }

    #[tokio::test]
    async fn sends_real_method_headers_and_body_and_captures_json() {
        let (url, server) = server("HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 8\r\nConnection: close\r\n\r\n{\"id\":7}");
        let response = execute(HttpRequest {
            method: "POST".into(),
            url: format!("{url}/orders"),
            headers: vec![("Authorization".into(), "Bearer test".into())],
            body: Some("payload".into()),
            timeout_ms: 2000,
        })
        .await
        .unwrap();
        let sent = server.join().unwrap();
        assert!(sent.starts_with("POST /orders HTTP/1.1"));
        assert!(sent.to_lowercase().contains("authorization: bearer test"));
        assert!(sent.ends_with("payload"));
        assert_eq!(response.status, 201);
        assert_eq!(response.body, "{\"id\":7}");
        assert!(!response.truncated);
    }

    #[tokio::test]
    async fn redirects_are_returned_instead_of_followed() {
        let (url, server) = server("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/unexpected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let response = execute(HttpRequest {
            method: "GET".into(),
            url,
            headers: vec![],
            body: None,
            timeout_ms: 2000,
        })
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(response.status, 302);
    }

    #[tokio::test]
    async fn rejects_non_http_schemes() {
        let result = execute(HttpRequest {
            method: "GET".into(),
            url: "file:///etc/passwd".into(),
            headers: vec![],
            body: None,
            timeout_ms: 2000,
        })
        .await;
        assert!(result.unwrap_err().contains("HTTP"));
    }

    #[tokio::test]
    async fn bounds_response_capture() {
        let body = "x".repeat(MAX_BODY + 100);
        let (url, server) = server(format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ));
        let response = execute(HttpRequest {
            method: "GET".into(),
            url,
            headers: vec![],
            body: None,
            timeout_ms: 2000,
        })
        .await
        .unwrap();
        server.join().unwrap();
        assert!(response.truncated);
        assert_eq!(response.size, MAX_BODY);
    }

    #[tokio::test]
    async fn cancelling_before_dispatch_prevents_network_and_cleans_run_state() {
        let state = HttpState::default();
        cancel_with_state("cancelled".into(), &state).unwrap();
        let result = send_with_state(
            "cancelled".into(),
            HttpRequest {
                method: "GET".into(),
                url: "http://127.0.0.1:1/".into(),
                headers: vec![],
                body: None,
                timeout_ms: 2000,
            },
            &state,
        )
        .await;
        assert_eq!(result.unwrap_err(), "Cancelled");
        assert!(state.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancels_an_active_request() {
        use std::sync::Arc;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (ready, started) = tokio::sync::oneshot::channel();
        let server = std::thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            ready.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(50));
        });
        let state = Arc::new(HttpState::default());
        let other = state.clone();
        let request = tokio::spawn(async move {
            send_with_state(
                "active".into(),
                HttpRequest {
                    method: "GET".into(),
                    url,
                    headers: vec![],
                    body: None,
                    timeout_ms: 2000,
                },
                &other,
            )
            .await
        });
        started.await.unwrap();
        cancel_with_state("active".into(), &state).unwrap();
        assert_eq!(request.await.unwrap().unwrap_err(), "Cancelled");
        assert!(state.0.lock().unwrap().is_empty());
        server.join().unwrap();
    }

    #[tokio::test]
    async fn times_out_a_stalled_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(100));
        });
        let result = execute(HttpRequest {
            method: "GET".into(),
            url,
            headers: vec![],
            body: None,
            timeout_ms: 20,
        })
        .await;
        assert_eq!(result.unwrap_err(), "Request timed out");
        server.join().unwrap();
    }
}
