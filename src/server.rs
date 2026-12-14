//! HTTP server: REST API, WebSocket (events + audio stream), MCP endpoint, static web UI.

use crate::app::{App, Ctl};
use crate::commands::{command_docs, safe_path};
use crate::devices;
use crate::summary;
use crate::tools;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as AxPath, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tower_http::services::ServeDir;

type S = State<Arc<App>>;

pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/project", get(get_project))
        .route("/summary", get(get_summary))
        .route("/read", get(get_read))
        .route("/describe", get(get_describe))
        .route("/devices", get(get_devices))
        .route("/history", get(get_history))
        .route("/commands", post(post_commands))
        .route("/undo", post(post_undo))
        .route("/redo", post(post_redo))
        .route("/transport", post(post_transport))
        .route("/note", post(post_note))
        .route("/render", post(post_render))
        .route("/analyze", post(post_analyze))
        .route("/image", get(get_image))
        .route("/upload", post(post_upload))
        .route("/peaks", get(get_peaks))
        .route("/webhook", get(get_webhook).post(post_webhook))
        .route("/comment", post(post_comment))
        .route("/comments", get(get_comments))
        .route("/comment/:id/reaction", post(post_reaction))
        .route("/tool/:name", post(post_tool))
        .route("/ws", get(ws_upgrade));
    let protected = Router::new()
        .nest("/api", api)
        .route("/mcp", post(mcp_post).get(mcp_get))
        .route("/renders/*path", get(get_render_file))
        .layer(middleware::from_fn_with_state(app.clone(), auth));
    Router::new()
        .merge(protected)
        // not behind the token: each comment's own key is what lets its receiver react
        .route("/hooks/comment/:id/reaction", post(post_reaction_keyed))
        .route("/llms.txt", get(llms_txt))
        .route("/openapi.json", get(openapi))
        .fallback_service(ServeDir::new(app.web_dir.clone()))
        // Without this a browser keeps using its copy of app.js after the file changes: files
        // served with only Last-Modified are cached heuristically, and a reload does not re-check them.
        .layer(middleware::map_response(|mut res: axum::response::Response| async move {
            res.headers_mut().entry(axum::http::header::CACHE_CONTROL).or_insert(axum::http::HeaderValue::from_static("no-cache"));
            res
        }))
        .layer(DefaultBodyLimit::max(1024 * 1024 * 1024))
        .with_state(app)
}

fn query_param(uri: &axum::http::Uri, key: &str) -> Option<String> {
    uri.query()?.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then(|| v.to_string())
    })
}

/// Constant-time comparison so the token cannot be guessed byte by byte from timing.
fn token_ok(given: &str, expected: &str) -> bool {
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn auth(State(app): S, req: Request, next: Next) -> Response {
    let header_token = req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).map(|s| s.to_string());
    let given = header_token.or_else(|| query_param(req.uri(), "token"));
    match given {
        Some(t) if token_ok(&t, &app.token) => next.run(req).await,
        _ => (StatusCode::UNAUTHORIZED, Json(json!({"error": "missing or wrong token. Send \"Authorization: Bearer <token>\" or add ?token=<token>. The token is printed when the server starts and stored in the project's .token file."}))).into_response(),
    }
}

fn actor_of(headers: &HeaderMap, body: Option<&Value>, default: &str) -> String {
    let raw = body
        .and_then(|b| b.get("actor"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| headers.get("x-actor").and_then(|v| v.to_str().ok()).map(|s| s.to_string()))
        .unwrap_or_else(|| default.to_string());
    let clean: String = raw.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ')).take(40).collect();
    if clean.is_empty() {
        default.to_string()
    } else {
        clean
    }
}

fn bad(msg: impl Into<String>) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({"error": msg.into()}))).into_response()
}

fn text(s: String) -> Response {
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], s).into_response()
}

// ------------------------------------------------------------------- reads

async fn get_project(State(app): S) -> Response {
    let store = app.store.lock().unwrap();
    let t = app.transport.lock().unwrap().clone();
    Json(json!({"project": &*store.project, "can_undo": store.can_undo(), "can_redo": store.can_redo(), "transport": t})).into_response()
}

async fn get_summary(State(app): S) -> Response {
    text(summary::project_summary(&app.project()))
}

async fn get_read(State(app): S, Query(q): Query<HashMap<String, String>>) -> Response {
    match tools::call(&app, "read", &json!({"id": q.get("id").cloned().unwrap_or_default()}), "reader") {
        Ok(o) => text(o.text),
        Err(e) => bad(e),
    }
}

async fn get_describe(Query(q): Query<HashMap<String, String>>) -> Response {
    match summary::describe(q.get("topic").map(|s| s.as_str()).unwrap_or("overview")) {
        Ok(s) => text(s),
        Err(e) => bad(e),
    }
}

async fn get_devices() -> Response {
    Json(json!({"devices": devices::all(), "commands": command_docs()})).into_response()
}

async fn get_history(State(app): S) -> Response {
    let store = app.store.lock().unwrap();
    Json(json!({"history": store.history, "can_undo": store.can_undo(), "can_redo": store.can_redo()})).into_response()
}

// ------------------------------------------------------------------ writes

async fn post_commands(State(app): S, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let actor = actor_of(&headers, Some(&body), "human");
    let commands = match body.get("commands").and_then(|c| c.as_array()) {
        Some(c) => c.clone(),
        None => match body.get("cmd") {
            Some(_) => vec![body.clone()],
            None => return bad("body must be {\"commands\": [...]} or a single command object"),
        },
    };
    let label = body.get("label").and_then(|v| v.as_str()).unwrap_or("");
    let dry = body.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(false);
    let exp = body.get("expected_revision").and_then(|v| v.as_u64());
    match app.apply(&commands, &actor, label, dry, exp) {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({"error": e.message, "index": e.index}))).into_response(),
    }
}

async fn post_undo(State(app): S, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let body = body.map(|b| b.0);
    let actor = actor_of(&headers, body.as_ref(), "human");
    let all = body.as_ref().and_then(|b| b.get("all")).and_then(|v| v.as_bool()).unwrap_or(false);
    match app.undo(&actor, all) {
        Ok(v) => Json(v).into_response(),
        Err(e) => bad(e),
    }
}

async fn post_redo(State(app): S, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let body = body.map(|b| b.0);
    let actor = actor_of(&headers, body.as_ref(), "human");
    match app.redo(&actor) {
        Ok(v) => Json(v).into_response(),
        Err(e) => bad(e),
    }
}

async fn run_tool(app: Arc<App>, name: &'static str, args: Value, actor: String) -> Response {
    let res = tokio::task::spawn_blocking(move || tools::call(&app, name, &args, &actor)).await;
    match res {
        Ok(Ok(o)) => Json(json!({"text": o.text, "data": o.json, "image_png_base64": o.image.map(|i| base64::engine::general_purpose::STANDARD.encode(i))})).into_response(),
        Ok(Err(e)) => bad(e),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": format!("tool crashed: {e}")}))).into_response(),
    }
}

fn strip_actor(mut body: Value) -> Value {
    if let Some(o) = body.as_object_mut() {
        o.remove("actor");
    }
    body
}

async fn post_transport(State(app): S, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let actor = actor_of(&headers, Some(&body), "human");
    if body.get("action").and_then(|v| v.as_str()) == Some("panic") {
        app.send(Ctl::Panic);
        return Json(json!({"text": "all sound stopped"})).into_response();
    }
    run_tool(app, "transport", strip_actor(body), actor).await
}

async fn post_note(State(app): S, Json(body): Json<Value>) -> Response {
    let Some(track) = body.get("track").and_then(|v| v.as_str()) else { return bad("note needs \"track\"") };
    let pitch = match body.get("pitch").map(crate::time::pitch_from_value) {
        Some(Ok(p)) => p,
        Some(Err(e)) => return bad(e),
        None => return bad("note needs \"pitch\""),
    };
    let vel = body.get("velocity").and_then(|v| v.as_u64()).unwrap_or(100).clamp(1, 127) as u8;
    let on = body.get("on").and_then(|v| v.as_bool()).unwrap_or(true);
    app.send(Ctl::Note { track: track.to_string(), pitch, vel, on });
    Json(json!({})).into_response()
}

async fn post_render(State(app): S, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let actor = actor_of(&headers, Some(&body), "human");
    run_tool(app, "render", strip_actor(body), actor).await
}

async fn post_analyze(State(app): S, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let actor = actor_of(&headers, Some(&body), "human");
    run_tool(app, "analyze", strip_actor(body), actor).await
}

/// Generic tool endpoint: POST /api/tool/<name> with the tool's arguments as the JSON body.
async fn post_tool(State(app): S, AxPath(name): AxPath<String>, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let body = body.map(|b| b.0).unwrap_or_else(|| json!({}));
    let actor = actor_of(&headers, Some(&body), "agent");
    let args = strip_actor(body);
    let res = tokio::task::spawn_blocking(move || tools::call(&app, &name, &args, &actor)).await;
    match res {
        Ok(Ok(o)) => Json(json!({"text": o.text, "data": o.json, "image_png_base64": o.image.map(|i| base64::engine::general_purpose::STANDARD.encode(i))})).into_response(),
        Ok(Err(e)) => bad(e),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": format!("tool crashed: {e}")}))).into_response(),
    }
}

async fn get_image(State(app): S, Query(q): Query<HashMap<String, String>>) -> Response {
    let kind = q.get("kind").map(|s| s.as_str()).unwrap_or("arrangement").to_string();
    let mut args = serde_json::Map::new();
    for k in ["from", "to", "clip"] {
        if let Some(v) = q.get(k) {
            args.insert(k.to_string(), json!(v));
        }
    }
    let name = match kind.as_str() {
        "arrangement" | "clip" => "screenshot",
        "spectrogram" | "waveform" => {
            args.insert("image".into(), json!(kind));
            "analyze"
        }
        _ => return bad("kind must be arrangement, clip, spectrogram or waveform"),
    };
    let res = tokio::task::spawn_blocking(move || tools::call(&app, name, &Value::Object(args), "viewer")).await;
    match res {
        Ok(Ok(o)) => match o.image {
            Some(png) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], png).into_response(),
            None => bad("no image produced"),
        },
        Ok(Err(e)) => bad(e),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")).into_response(),
    }
}

/// Upload a WAV into the project's audio/ folder: POST /api/upload?name=take1.wav with the raw file body.
async fn post_upload(State(app): S, Query(q): Query<HashMap<String, String>>, body: Bytes) -> Response {
    let Some(name) = q.get("name") else { return bad("upload needs ?name=<file>.wav") };
    let base = name.rsplit(['/', '\\']).next().unwrap_or("audio.wav");
    let clean: String = base.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).collect();
    if !clean.to_ascii_lowercase().ends_with(".wav") {
        return bad("only .wav files can be uploaded; convert other formats to WAV first");
    }
    if let Err(e) = crate::wav::parse(&body) {
        return bad(format!("{clean} is not a readable WAV: {e}"));
    }
    let dir = app.dir.join("audio");
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(dir.join(&clean), &body)) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response();
    }
    Json(json!({"path": format!("audio/{clean}")})).into_response()
}

/// Waveform overview of a project audio file: GET /api/peaks?path=audio/take1.wav
/// Returns {"seconds", "peaks": [absolute peak per bin, 0..1]}. Cached per file and mtime.
async fn get_peaks(State(app): S, Query(q): Query<HashMap<String, String>>) -> Response {
    type Cache = std::sync::Mutex<HashMap<String, (std::time::SystemTime, Value)>>;
    static CACHE: std::sync::OnceLock<Cache> = std::sync::OnceLock::new();
    let Some(rel) = q.get("path").and_then(|p| safe_path(p).ok()) else { return bad("peaks needs ?path=<wav inside the project>") };
    let full = app.dir.join(&rel);
    let Ok(mtime) = std::fs::metadata(&full).and_then(|m| m.modified()) else { return StatusCode::NOT_FOUND.into_response() };
    let cache = CACHE.get_or_init(Default::default);
    if let Some((t, v)) = cache.lock().unwrap().get(&rel) {
        if *t == mtime {
            return Json(v.clone()).into_response();
        }
    }
    let computed = tokio::task::spawn_blocking(move || {
        let (frames, sr) = crate::wav::read(&full).map_err(|e| e.to_string())?;
        let bins = 2000.min(frames.len().max(1));
        let per = frames.len() as f64 / bins as f64;
        let peaks: Vec<f64> = (0..bins)
            .map(|b| {
                let a = (b as f64 * per) as usize;
                let z = (((b + 1) as f64 * per) as usize).min(frames.len()).max(a + 1).min(frames.len());
                let pk = frames[a..z].iter().fold(0.0f64, |m, f| m.max(f[0].abs()).max(f[1].abs()));
                (pk.min(1.0) * 1000.0).round() / 1000.0
            })
            .collect();
        Ok::<Value, String>(json!({"seconds": frames.len() as f64 / sr as f64, "peaks": peaks}))
    })
    .await;
    match computed {
        Ok(Ok(v)) => {
            cache.lock().unwrap().insert(rel, (mtime, v.clone()));
            Json(v).into_response()
        }
        Ok(Err(e)) => bad(e),
        Err(e) => bad(e.to_string()),
    }
}

// ---------------------------------------------------------------- comments

async fn get_webhook(State(app): S) -> Response {
    Json(json!({"url": app.webhook.lock().unwrap().clone()})).into_response()
}

/// Set where comments go: POST /api/webhook {"url": "https://…"}; an empty url turns them off.
async fn post_webhook(State(app): S, Json(body): Json<Value>) -> Response {
    match app.set_webhook(body.get("url").and_then(|v| v.as_str()).unwrap_or("")) {
        Ok(url) => Json(json!({"url": url})).into_response(),
        Err(e) => bad(e),
    }
}

/// Comment on something in the project: POST /api/comment {"text", "target", "context", "source"}.
/// The comment is posted to the configured webhook as
/// {"event": "comment", "id", "text", "author", "time", "project", "target", "context", "source"}
/// and this request succeeds only if the webhook accepted it. `project` identifies the song
/// (name, folder, revision); `target` is what the comment is about and
/// `context` what was selected at the time, both as the client describes them.
/// A delivered comment is kept beside the project (`.comments.json`) for GET /api/comments,
/// and open clients are told of it.
async fn post_comment(State(app): S, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let actor = actor_of(&headers, Some(&body), "human");
    let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if text.is_empty() {
        return bad("a comment needs \"text\"");
    }
    if text.chars().count() > 4000 {
        return bad("a comment can be at most 4000 characters");
    }
    let part = |k: &str| body.get(k).filter(|v| v.is_object()).cloned().unwrap_or(Value::Null);
    let (target, context) = (part("target"), part("context"));
    if target.to_string().len() + context.to_string().len() > 64 * 1024 {
        return bad("the comment's target and context are too large (64 kB at most)");
    }
    let Some(url) = app.webhook.lock().unwrap().clone() else {
        return bad("no webhook address is configured, so the comment has nowhere to go. Set one with POST /api/webhook {\"url\": \"https://…\"}, `daw serve --webhook URL` or $DAW_WEBHOOK.");
    };
    let project = app.project();
    // enough to find the project and the state the comment was made on; the receiver reads the rest itself
    let meta = json!({"name": project.name, "folder": app.dir.file_name().map(|n| n.to_string_lossy().to_string()), "revision": project.revision});
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    // unique across restarts too, so a late reaction cannot land on another comment
    let id = format!("c{:x}-{}", now.as_millis(), NEXT.fetch_add(1, Ordering::Relaxed));
    // The receiver reacts with this address and key, so it never needs the server's own token.
    let key = random_key();
    let react_url = format!("{}/hooks/comment/{id}/reaction", app.local_url.lock().unwrap());
    let payload = json!({
        "event": "comment",
        "id": id,
        "reaction": {"url": react_url, "key": key},
        "text": text,
        "author": actor,
        "time": now.as_secs(),
        "project": meta,
        "target": target,
        "context": context,
        "source": body.get("source").and_then(|v| v.as_str()).map(|s| s.chars().take(200).collect::<String>()),
    });
    // Remembered before it is sent: the receiver may react while it is still answering the webhook.
    {
        let mut list = app.comments.lock().unwrap();
        if list.len() >= COMMENTS_KEPT {
            list.remove(0);
        }
        list.push(json!({"id": id, "text": text, "author": actor, "time": now.as_secs(), "revision": project.revision, "target": target, "context": context, "reaction": null, "key": key}));
    }
    let sent = tokio::task::spawn_blocking(move || deliver(&url, &payload)).await;
    if matches!(sent, Ok(Ok(_))) {
        // as it is now: the receiver may have reacted already
        let comment = app.comments.lock().unwrap().iter().find(|c| c["id"] == id.as_str()).map(without_key);
        if let Some(c) = comment {
            app.emit(json!({"type": "comment", "comment": c}));
        }
    } else {
        app.comments.lock().unwrap().retain(|c| c["id"] != id.as_str());
    }
    // also after a failure: a reaction that came in meanwhile may have saved the comment
    app.save_comments();
    match sent {
        Ok(Ok(status)) => Json(json!({"delivered": true, "status": status, "id": id})).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({"error": e}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    }
}

/// How many comments are kept, in memory and in the project's `.comments.json`: the latest ones.
const COMMENTS_KEPT: usize = 200;
const REACTIONS: [&str; 2] = ["eyes", "cleared"];

/// The project's latest comments, oldest first, each with its target, the context it was made
/// in and its current reaction.
async fn get_comments(State(app): S) -> Response {
    Json(json!({"comments": app.comments.lock().unwrap().iter().map(without_key).collect::<Vec<_>>()})).into_response()
}

/// A comment as clients see it: the reaction key is for the webhook's receiver only.
fn without_key(c: &Value) -> Value {
    let mut c = c.clone();
    if let Some(o) = c.as_object_mut() {
        o.remove("key");
    }
    c
}

/// 128 random bits as hex.
fn random_key() -> String {
    use std::io::Read;
    let mut bytes = [0u8; 16];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes)).is_err() {
        // no random device: the hasher's per-process random seed, stirred with the clock
        use std::hash::{BuildHasher, Hasher};
        for chunk in bytes.chunks_mut(8) {
            let mut h = std::collections::hash_map::RandomState::new().build_hasher();
            h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
            chunk.copy_from_slice(&h.finish().to_le_bytes());
        }
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// React to a comment: POST /api/comment/<id>/reaction {"reaction": "eyes" | "cleared", "actor"}.
/// The id is the one in the webhook payload. A comment has one reaction at a time: "eyes" says
/// someone is looking at it, "cleared" that it has been dealt with. Open clients are told at once.
async fn post_reaction(State(app): S, AxPath(id): AxPath<String>, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let body = body.map(|b| b.0).unwrap_or_else(|| json!({}));
    react(&app, &id, &body, &actor_of(&headers, Some(&body), "agent"), false)
}

/// The same for the webhook's receiver, which has no token: POST /hooks/comment/<id>/reaction
/// {"reaction", "key", "actor"} with the address and key from the payload's "reaction".
async fn post_reaction_keyed(State(app): S, AxPath(id): AxPath<String>, headers: HeaderMap, body: Option<Json<Value>>) -> Response {
    let body = body.map(|b| b.0).unwrap_or_else(|| json!({}));
    react(&app, &id, &body, &actor_of(&headers, Some(&body), "agent"), true)
}

fn react(app: &Arc<App>, id: &str, body: &Value, actor: &str, keyed: bool) -> Response {
    let reaction = body.get("reaction").and_then(|v| v.as_str()).unwrap_or("");
    let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let comment = {
        let mut list = app.comments.lock().unwrap();
        let found = list.iter_mut().find(|c| c["id"] == id);
        // without the token, an unknown comment and a wrong key look the same
        if keyed && !found.as_ref().is_some_and(|c| token_ok(body.get("key").and_then(|k| k.as_str()).unwrap_or(""), c["key"].as_str().unwrap_or(""))) {
            return (StatusCode::FORBIDDEN, Json(json!({"error": "unknown comment or wrong key: both come from the webhook payload's \"reaction\""}))).into_response();
        }
        let Some(c) = found else {
            return (StatusCode::NOT_FOUND, Json(json!({"error": format!("no comment \"{id}\": ids come from the webhook payload, and only the project's latest {COMMENTS_KEPT} comments can be reacted to")}))).into_response();
        };
        if !REACTIONS.contains(&reaction) {
            return bad(format!("\"reaction\" must be one of: {}", REACTIONS.join(", ")));
        }
        c["reaction"] = json!({"reaction": reaction, "by": actor, "time": time});
        without_key(c)
    };
    app.save_comments();
    app.emit(json!({"type": "reaction", "comment": comment}));
    Json(comment).into_response()
}

fn deliver(url: &str, payload: &Value) -> Result<u16, String> {
    let agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(10)).build();
    let sent = agent.post(url).set("Content-Type", "application/json").set("User-Agent", concat!("web-daw/", env!("CARGO_PKG_VERSION"))).send_string(&payload.to_string());
    match sent {
        Ok(r) => Ok(r.status()),
        Err(ureq::Error::Status(code, r)) => {
            let said: String = r.into_string().unwrap_or_default().trim().chars().take(200).collect();
            Err(format!("the webhook refused the comment: HTTP {code}{}", if said.is_empty() { String::new() } else { format!(" ({said})") }))
        }
        Err(e) => Err(format!("the webhook could not be reached: {e}")),
    }
}

async fn get_render_file(State(app): S, AxPath(path): AxPath<String>) -> Response {
    let Ok(rel) = safe_path(&path) else { return StatusCode::NOT_FOUND.into_response() };
    let full = app.dir.join("renders").join(&rel);
    match tokio::fs::read(&full).await {
        Ok(bytes) => {
            let ct = match rel.rsplit('.').next() {
                Some("wav") => "audio/wav",
                Some("mp3") => "audio/mpeg",
                Some("flac") => "audio/flac",
                _ => "application/octet-stream",
            };
            ([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "no-store")], bytes).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

// --------------------------------------------------------------- websocket

async fn ws_upgrade(State(app): S, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| ws_session(app, socket))
}

async fn ws_session(app: Arc<App>, socket: WebSocket) {
    let (mut tx, mut rx) = socket.split();
    let mut events = app.events.subscribe();
    let mut audio = app.audio.subscribe();
    let mut listening = false;
    static NEXT_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let session = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
    let hello = {
        let p = app.project();
        json!({"type": "hello", "revision": p.revision, "sample_rate": p.sample_rate})
    };
    if tx.send(Message::Text(hello.to_string())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            ev = events.recv() => match ev {
                Ok(s) => {
                    if tx.send(Message::Text(s)).await.is_err() { break; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // the client missed events: tell it to refetch
                    if tx.send(Message::Text(json!({"type": "resync"}).to_string())).await.is_err() { break; }
                }
                Err(_) => break,
            },
            chunk = audio.recv() => match chunk {
                Ok(bytes) => {
                    if listening && tx.send(Message::Binary(bytes.to_vec())).await.is_err() { break; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => break,
            },
            msg = rx.next() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                    match v.get("type").and_then(|x| x.as_str()) {
                        Some("audio") => {
                            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(false);
                            if on != listening {
                                listening = on;
                                if on { app.listeners.fetch_add(1, Ordering::Relaxed); } else { app.listeners.fetch_sub(1, Ordering::Relaxed); }
                            }
                        }
                        Some("note") => {
                            if let (Some(track), Some(pitch)) = (v.get("track").and_then(|x| x.as_str()), v.get("pitch").and_then(|x| x.as_u64())) {
                                let vel = v.get("velocity").and_then(|x| x.as_u64()).unwrap_or(100).clamp(1, 127) as u8;
                                let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(true);
                                app.send(Ctl::Note { track: track.to_string(), pitch: pitch.min(127) as u8, vel, on });
                            }
                        }
                        // which devices this client is looking at: {"type":"probe","devices":[{"id":"bass/eq","fft":true}]}
                        Some("probe") => {
                            let list: Vec<(String, bool)> = v
                                .get("devices")
                                .and_then(|d| d.as_array())
                                .map(|a| a.iter().filter_map(|d| Some((d.get("id")?.as_str()?.to_string(), d.get("fft").and_then(|x| x.as_bool()).unwrap_or(false)))).take(32).collect())
                                .unwrap_or_default();
                            app.probe_owner.store(if list.is_empty() { 0 } else { session }, Ordering::Relaxed);
                            app.send(Ctl::Probe(list));
                        }
                        // a control being dragged: heard at once, saved only when the client commits it
                        // {"type":"param","device":"bass/eq","params":{"mid1_freq":900}}
                        Some("param") => {
                            let (Some(id), Some(params)) = (v.get("device").and_then(|x| x.as_str()), v.get("params").and_then(|x| x.as_object())) else { continue };
                            let project = app.project();
                            let Some(spec) = project.find_device(id).and_then(|(_, d)| devices::spec(&d.kind)) else { continue };
                            for (name, value) in params {
                                if let (Some(ps), Some(x)) = (spec.param(name), value.as_f64().filter(|x| x.is_finite())) {
                                    app.send(Ctl::Param { device: id.to_string(), name: name.clone(), value: x.clamp(ps.min, ps.max) });
                                }
                            }
                        }
                        _ => {}
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    if listening {
        app.listeners.fetch_sub(1, Ordering::Relaxed);
    }
    if app.probe_owner.compare_exchange(session, 0, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
        app.send(Ctl::Probe(vec![]));
    }
}

// --------------------------------------------------------------------- mcp

const MCP_INSTRUCTIONS: &str = "Web DAW: compose, mix and render music by applying commands to a project. Start with get_project, read `describe overview` once for the time, pitch and command formats, then use apply with batches of commands. Use render and analyze to check the sound, since you cannot hear it.";

pub fn mcp_handle(app: &Arc<App>, msg: &Value, actor: &str) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let result: Result<Value, (i64, String)> = match method {
        "initialize" => {
            let version = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("2025-06-18");
            Ok(json!({
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "web-daw", "version": env!("CARGO_PKG_VERSION")},
                "instructions": MCP_INSTRUCTIONS
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tools::tool_list()})),
        "tools/call" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            match tools::call(app, name, &args, actor) {
                Ok(o) => {
                    let mut content = vec![json!({"type": "text", "text": o.text})];
                    if let Some(png) = o.image {
                        content.push(json!({"type": "image", "data": base64::engine::general_purpose::STANDARD.encode(png), "mimeType": "image/png"}));
                    }
                    Ok(json!({"content": content, "isError": false}))
                }
                Err(e) => Ok(json!({"content": [{"type": "text", "text": e}], "isError": true})),
            }
        }
        "resources/list" => Ok(json!({"resources": []})),
        "prompts/list" => Ok(json!({"prompts": []})),
        m if m.starts_with("notifications/") => return None,
        other => Err((-32601, format!("method not found: {other}"))),
    };
    // notifications (no id) get no response
    let id = id?;
    Some(match result {
        Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
        Err((code, message)) => json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}),
    })
}

async fn mcp_post(State(app): S, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, body: Bytes) -> Response {
    // Browsers send an Origin header; a local MCP endpoint must not accept cross-site requests.
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
        let origin_host = origin.split("://").nth(1).unwrap_or("");
        if origin_host != host {
            return (StatusCode::FORBIDDEN, "cross-origin MCP requests are not allowed").into_response();
        }
    }
    let actor = q.get("actor").cloned().or_else(|| headers.get("x-actor").and_then(|v| v.to_str().ok()).map(|s| s.to_string())).unwrap_or_else(|| "agent".to_string());
    let actor: String = actor.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).take(40).collect();
    let actor = if actor.is_empty() { "agent".to_string() } else { actor };
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => return Json(json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": format!("parse error: {e}")}})).into_response(),
    };
    let out = tokio::task::spawn_blocking(move || match &msg {
        Value::Array(batch) => {
            let rs: Vec<Value> = batch.iter().filter_map(|m| mcp_handle(&app, m, &actor)).collect();
            if rs.is_empty() {
                None
            } else {
                Some(Value::Array(rs))
            }
        }
        single => mcp_handle(&app, single, &actor),
    })
    .await;
    match out {
        Ok(Some(v)) => Json(v).into_response(),
        Ok(None) => StatusCode::ACCEPTED.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")).into_response(),
    }
}

async fn mcp_get() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, "this MCP server answers POST requests (streamable HTTP without server-initiated streams)").into_response()
}

// -------------------------------------------------------------------- docs

async fn llms_txt() -> Response {
    let mut s = String::from("# Web DAW\n\n> A server-side digital audio workstation that agents drive with commands. Every change is a typed command; batches are atomic and undoable.\n\n");
    s.push_str("## Connect\n\n- MCP (streamable HTTP): POST /mcp with header `Authorization: Bearer <token>`. Add `?actor=<name>` so your edits are labelled.\n- MCP (stdio): `daw mcp --url <server> --token <token>`\n- REST: every MCP tool is also `POST /api/tool/<name>` with the arguments as JSON. Plain reads: GET /api/summary, GET /api/read?id=, GET /api/describe?topic=\n- Events: WebSocket /api/ws?token=<token>\n\n## Tools\n\n");
    for t in tools::tool_list().as_array().unwrap() {
        s.push_str(&format!("- `{}`: {}\n", t["name"].as_str().unwrap(), t["description"].as_str().unwrap()));
    }
    s.push_str("\n## Reference\n\n```\n");
    s.push_str(&summary::describe("overview").unwrap_or_default());
    s.push_str("```\n");
    text(s)
}

async fn openapi() -> Response {
    let mut paths = serde_json::Map::new();
    for t in tools::tool_list().as_array().unwrap() {
        paths.insert(
            format!("/api/tool/{}", t["name"].as_str().unwrap()),
            json!({"post": {
                "summary": t["description"],
                "requestBody": {"content": {"application/json": {"schema": t["inputSchema"]}}},
                "responses": {"200": {"description": "{text, data, image_png_base64}"}, "400": {"description": "{error} with a hint on how to fix the request"}}
            }}),
        );
    }
    for (path, desc) in [("/api/project", "Full project as JSON"), ("/api/summary", "Compact text summary"), ("/api/read", "Text detail for ?id="), ("/api/describe", "Documentation for ?topic="), ("/api/history", "Edit history with actors"), ("/api/devices", "Device and command registry as JSON")] {
        paths.insert(path.to_string(), json!({"get": {"summary": desc, "responses": {"200": {"description": "ok"}}}}));
    }
    paths.insert("/api/webhook".into(), json!({"get": {"summary": "Where comments are posted: {url}", "responses": {"200": {"description": "ok"}}}, "post": {"summary": "Set the comment webhook: {url}; an empty url turns comments off", "responses": {"200": {"description": "{url}"}, "400": {"description": "{error}"}}}}));
    paths.insert("/api/comment".into(), json!({"post": {"summary": "Post a comment to the webhook: {text, target, context, actor}", "responses": {"200": {"description": "{delivered, status}"}, "400": {"description": "{error}"}, "502": {"description": "{error}: the webhook did not accept it"}}}}));
    paths.insert("/api/comments".into(), json!({"get": {"summary": "The project's latest comments, each with its target, context and reaction", "responses": {"200": {"description": "{comments}"}}}}));
    paths.insert("/api/comment/{id}/reaction".into(), json!({"post": {"summary": "React to a comment (id from the webhook payload): {reaction: \"eyes\" | \"cleared\", actor}", "responses": {"200": {"description": "the comment with its reaction"}, "400": {"description": "{error}"}, "404": {"description": "{error}: unknown comment"}}}}));
    paths.insert("/api/commands".into(), json!({"post": {"summary": "Apply a batch of commands: {commands, actor, label, dry_run, expected_revision}", "responses": {"200": {"description": "{revision, results}"}, "400": {"description": "{error, index}"}}}}));
    Json(json!({
        "openapi": "3.1.0",
        "info": {"title": "Web DAW", "version": env!("CARGO_PKG_VERSION")},
        "components": {"securitySchemes": {"bearer": {"type": "http", "scheme": "bearer"}}},
        "security": [{"bearer": []}],
        "paths": paths
    }))
    .into_response()
}
