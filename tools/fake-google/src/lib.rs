//! A stand-in for Google's OAuth 2.0 sign-in (the authorization-code flow), for demos and
//! tests of Web DAW. It answers the three endpoints the flow uses, at Google's own paths:
//!
//! - `GET  /o/oauth2/v2/auth`  the consent page (accounts.google.com): pick an account
//! - `POST /token`             code → access token (oauth2.googleapis.com)
//! - `GET  /v1/userinfo`       access token → profile (openidconnect.googleapis.com)
//!
//! Accounts are a fixed list (with a form to add one on the fly); there are no passwords. Never
//! expose it where a real sign-in is expected: anyone reaching it can be anyone.

use axum::extract::{Form, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// An account people can sign in as.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FakeUser {
    pub email: String,
    pub name: String,
    #[serde(default)]
    pub picture: Option<String>,
    /// Whether Google would say the email address is verified.
    #[serde(default = "yes")]
    pub email_verified: bool,
}

fn yes() -> bool {
    true
}

impl FakeUser {
    pub fn new(name: &str, email: &str) -> FakeUser {
        FakeUser { email: email.to_lowercase(), name: name.to_string(), picture: None, email_verified: true }
    }

    /// Google's stable account id: the same email always gets the same one.
    pub fn sub(&self) -> String {
        // FNV-1a: stable across runs and platforms
        let mut h: u64 = 0xcbf29ce484222325;
        for b in self.email.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("1{:019}", h % 10u64.pow(19))
    }
}

/// A few generic accounts to sign in as.
pub fn default_users() -> Vec<FakeUser> {
    vec![FakeUser::new("Ada Lovelace", "ada@example.com"), FakeUser::new("Alan Turing", "alan@example.com"), FakeUser::new("Grace Hopper", "grace@example.com")]
}

/// What the fake expects from the app signing in, as Google would from a registered OAuth client.
#[derive(Clone, Debug)]
pub struct Config {
    pub client_id: String,
    pub client_secret: String,
    /// Allowed redirect URIs; empty allows any http(s) address.
    pub redirect_uris: Vec<String>,
    pub users: Vec<FakeUser>,
}

struct Grant {
    email: String,
    client_id: String,
    redirect_uri: String,
    issued: Instant,
}

struct Inner {
    cfg: Config,
    users: Vec<FakeUser>,
    codes: HashMap<String, Grant>,
    tokens: HashMap<String, (String, Instant)>,
}

type S = State<Arc<Mutex<Inner>>>;

const CODE_LIFETIME: Duration = Duration::from_secs(600);
const TOKEN_LIFETIME: Duration = Duration::from_secs(3600);

/// The fake's routes.
pub fn router(cfg: Config) -> Router {
    let users = if cfg.users.is_empty() { default_users() } else { cfg.users.clone() };
    let inner = Inner { cfg, users, codes: HashMap::new(), tokens: HashMap::new() };
    Router::new()
        .route("/", get(index))
        .route("/o/oauth2/v2/auth", get(consent))
        .route("/o/oauth2/v2/auth/choose", get(choose))
        .route("/token", post(token))
        .route("/v1/userinfo", get(userinfo))
        .with_state(Arc::new(Mutex::new(inner)))
}

fn random(n: usize) -> String {
    use std::io::Read;
    let mut b = vec![0u8; n];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_err() {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        for (i, x) in b.iter_mut().enumerate() {
            *x = (t >> ((i % 16) * 8)) as u8 ^ i as u8;
        }
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// An error page like Google's, for mistakes in the app's request (not the person's).
fn bad_request(title: &str, detail: &str) -> Response {
    (StatusCode::BAD_REQUEST, Html(page(title, &format!("<div class=\"err\"><h2>{}</h2><p>{}</p></div>", esc(title), esc(detail))))).into_response()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AuthParams {
    client_id: String,
    redirect_uri: String,
    response_type: String,
    scope: String,
    state: String,
    prompt: String,
    // the account form
    email: String,
    name: String,
}

fn check_client(inner: &Inner, p: &AuthParams, choosing: bool) -> Result<(), Response> {
    if p.client_id != inner.cfg.client_id {
        return Err(bad_request("Error 401: invalid_client", "The OAuth client was not found. Check the client id the app was started with."));
    }
    let http = p.redirect_uri.starts_with("http://") || p.redirect_uri.starts_with("https://");
    let allowed = if inner.cfg.redirect_uris.is_empty() { http } else { inner.cfg.redirect_uris.contains(&p.redirect_uri) };
    if !allowed {
        return Err(bad_request("Error 400: redirect_uri_mismatch", &format!("The redirect URI in the request, {}, does not match the ones authorized for the OAuth client.", p.redirect_uri)));
    }
    if !choosing && p.response_type != "code" {
        return Err(bad_request("Error 400: unsupported_response_type", "Only the authorization-code flow (response_type=code) is supported."));
    }
    Ok(())
}

async fn index() -> Html<String> {
    Html(page("Fake Google sign-in", "<div class=\"card\"><h1>Fake Google sign-in</h1><p class=\"muted\">A stand-in for Google's OAuth 2.0 endpoints, for demos and tests.</p><ul class=\"muted\"><li><code>GET /o/oauth2/v2/auth</code></li><li><code>POST /token</code></li><li><code>GET /v1/userinfo</code></li></ul></div>"))
}

fn avatar(u: &FakeUser) -> String {
    const COLOURS: [&str; 8] = ["#1a73e8", "#e8710a", "#188038", "#d93025", "#9334e6", "#007b83", "#c5221f", "#3949ab"];
    let initials: String = u.name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase();
    let colour = COLOURS[(u.sub().bytes().map(|b| b as usize).sum::<usize>()) % COLOURS.len()];
    match &u.picture {
        Some(p) => format!("<img class=\"av\" src=\"{}\" alt=\"\">", esc(p)),
        None => format!("<span class=\"av\" style=\"background:{colour}\">{}</span>", esc(&initials)),
    }
}

async fn consent(State(st): S, Query(p): Query<AuthParams>) -> Response {
    let inner = st.lock().unwrap();
    if let Err(r) = check_client(&inner, &p, false) {
        return r;
    }
    let app = p.redirect_uri.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("the app");
    let base = format!("/o/oauth2/v2/auth/choose?client_id={}&redirect_uri={}&state={}", enc(&p.client_id), enc(&p.redirect_uri), enc(&p.state));
    let cards: String = inner
        .users
        .iter()
        .map(|u| {
            format!(
                "<a class=\"acct\" href=\"{base}&amp;email={}\">{}<span class=\"who\"><b>{}</b><small>{}</small></span>{}</a>",
                enc(&u.email),
                avatar(u),
                esc(&u.name),
                esc(&u.email),
                if u.email_verified { String::new() } else { "<span class=\"tag\">unverified</span>".into() }
            )
        })
        .collect();
    let body = format!(
        r#"<div class="card">
  <div class="g">G</div>
  <h1>Choose an account</h1>
  <p class="muted">to continue to <b>{}</b></p>
  <div class="demo">Sign in with Google (demo): no passwords, for trying things out.</div>
  <div class="list">{cards}</div>
  <details>
    <summary>Use another account</summary>
    <form method="get" action="/o/oauth2/v2/auth/choose">
      <input type="hidden" name="client_id" value="{}">
      <input type="hidden" name="redirect_uri" value="{}">
      <input type="hidden" name="state" value="{}">
      <input name="name" placeholder="Name" required autocomplete="off">
      <input name="email" type="email" placeholder="Email" required autocomplete="off">
      <button>Continue</button>
    </form>
  </details>
  <p class="fine">Scopes asked for: {}</p>
</div>"#,
        esc(app),
        esc(&p.client_id),
        esc(&p.redirect_uri),
        esc(&p.state),
        esc(if p.scope.is_empty() { "none" } else { &p.scope })
    );
    let _ = &p.prompt;
    Html(page("Sign in - Google Accounts (demo)", &body)).into_response()
}

async fn choose(State(st): S, Query(p): Query<AuthParams>) -> Response {
    let mut inner = st.lock().unwrap();
    if let Err(r) = check_client(&inner, &p, true) {
        return r;
    }
    let email = p.email.trim().to_lowercase();
    if !email.contains('@') {
        return bad_request("Couldn't find your Google Account", "Enter a valid email address.");
    }
    if !inner.users.iter().any(|u| u.email == email) {
        if p.name.trim().is_empty() {
            return bad_request("Couldn't find your Google Account", &format!("There is no account {email} here."));
        }
        let user = FakeUser::new(p.name.trim(), &email);
        inner.users.push(user);
    }
    let code = format!("4/{}", random(24));
    inner.codes.insert(code.clone(), Grant { email, client_id: p.client_id.clone(), redirect_uri: p.redirect_uri.clone(), issued: Instant::now() });
    let sep = if p.redirect_uri.contains('?') { '&' } else { '?' };
    let to = format!("{}{sep}code={}&state={}&scope={}", p.redirect_uri, enc(&code), enc(&p.state), enc("openid email profile"));
    (StatusCode::FOUND, [(header::LOCATION, to)]).into_response()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct TokenForm {
    grant_type: String,
    code: String,
    client_id: String,
    client_secret: String,
    redirect_uri: String,
}

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    (status, Json(json!({"error": error, "error_description": description}))).into_response()
}

async fn token(State(st): S, Form(f): Form<TokenForm>) -> Response {
    let mut inner = st.lock().unwrap();
    if f.client_id != inner.cfg.client_id || f.client_secret != inner.cfg.client_secret {
        return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client", "The OAuth client was not found.");
    }
    if f.grant_type != "authorization_code" {
        return oauth_error(StatusCode::BAD_REQUEST, "unsupported_grant_type", "Invalid grant_type: only authorization_code is supported.");
    }
    // a code is used once, whatever happens
    let Some(g) = inner.codes.remove(&f.code) else { return oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", "Malformed auth code.") };
    if g.issued.elapsed() > CODE_LIFETIME || g.client_id != f.client_id {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", "Bad Request");
    }
    if g.redirect_uri != f.redirect_uri {
        return oauth_error(StatusCode::BAD_REQUEST, "redirect_uri_mismatch", "Bad Request");
    }
    let access = format!("ya29.{}", random(32));
    inner.tokens.insert(access.clone(), (g.email, Instant::now()));
    Json(json!({"access_token": access, "token_type": "Bearer", "expires_in": TOKEN_LIFETIME.as_secs() - 1, "scope": "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile"})).into_response()
}

async fn userinfo(State(st): S, headers: HeaderMap) -> Response {
    let inner = st.lock().unwrap();
    let bearer = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
    let Some((email, issued)) = inner.tokens.get(bearer) else {
        return (StatusCode::UNAUTHORIZED, Json(json!({"error": "invalid_request", "error_description": "Invalid Credentials"}))).into_response();
    };
    if issued.elapsed() > TOKEN_LIFETIME {
        return (StatusCode::UNAUTHORIZED, Json(json!({"error": "invalid_token", "error_description": "Token expired"}))).into_response();
    }
    let Some(u) = inner.users.iter().find(|u| &u.email == email) else {
        return (StatusCode::UNAUTHORIZED, Json(json!({"error": "invalid_token"}))).into_response();
    };
    let mut v = json!({
        "sub": u.sub(),
        "email": u.email,
        "email_verified": u.email_verified,
        "name": u.name,
        "given_name": u.name.split_whitespace().next().unwrap_or(&u.name),
    });
    if let Some(last) = u.name.split_whitespace().nth(1) {
        v["family_name"] = json!(last);
    }
    if let Some(p) = &u.picture {
        v["picture"] = json!(p);
    }
    Json(v).into_response()
}

fn page(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{}</title><style>
*{{box-sizing:border-box}}
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#f0f4f9;font:15px/1.45 "Google Sans",Roboto,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f1f1f;padding:24px}}
.card{{background:#fff;border-radius:28px;padding:36px 40px 28px;width:min(460px,100%);box-shadow:0 1px 3px rgba(60,64,67,.15),0 4px 16px rgba(60,64,67,.08)}}
.g{{font:700 30px/1 "Product Sans",system-ui;background:conic-gradient(from -45deg,#ea4335 0 25%,#4285f4 0 50%,#34a853 0 75%,#fbbc05 0);-webkit-background-clip:text;background-clip:text;color:transparent;width:max-content;margin-bottom:14px}}
h1{{font-size:26px;font-weight:400;margin:0 0 6px}}
.muted{{color:#444746;margin:0 0 18px}}
.demo{{background:#e8f0fe;color:#174ea6;border-radius:12px;padding:9px 12px;font-size:13px;margin-bottom:14px}}
.list{{border-top:1px solid #e3e3e3}}
.acct{{display:flex;align-items:center;gap:14px;padding:12px 8px;border-bottom:1px solid #e3e3e3;color:inherit;text-decoration:none;border-radius:8px}}
.acct:hover{{background:#f3f6fc}}
.av{{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:600;font-size:14px;flex:none;object-fit:cover}}
.who{{display:flex;flex-direction:column;min-width:0}}.who b{{font-weight:500}}.who small{{color:#444746;overflow:hidden;text-overflow:ellipsis}}
.tag{{margin-left:auto;font-size:11px;color:#b3261e;border:1px solid #f2b8b5;border-radius:10px;padding:1px 8px}}
details{{margin-top:14px}}summary{{cursor:pointer;color:#0b57d0;font-weight:500;padding:6px 0}}
form{{display:grid;gap:10px;margin-top:10px}}
input{{font:inherit;padding:12px 14px;border:1px solid #747775;border-radius:6px}}input:focus{{outline:2px solid #0b57d0;border-color:transparent}}
button{{justify-self:end;font:inherit;font-weight:500;background:#0b57d0;color:#fff;border:0;border-radius:20px;padding:9px 22px;cursor:pointer}}
.fine{{color:#5e5e5e;font-size:12px;margin:18px 0 0}}
.err h2{{font-weight:400;color:#b3261e}}
code{{background:#f1f3f4;padding:1px 5px;border-radius:4px}}
</style></head><body>{}</body></html>"#,
        esc(title),
        body
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accounts_have_stable_ids() {
        let a = FakeUser::new("Ada", "Ada@Example.com");
        assert_eq!(a.email, "ada@example.com");
        assert_eq!(a.sub(), FakeUser::new("Ada L", "ada@example.com").sub());
        assert_ne!(a.sub(), FakeUser::new("Alan", "alan@example.com").sub());
        assert_eq!(a.sub().len(), 20);
    }

    #[test]
    fn users_file_format() {
        let users: Vec<FakeUser> = serde_json::from_str(r#"[{"email":"a@x.com","name":"A"},{"email":"b@x.com","name":"B","email_verified":false,"picture":"https://p"}]"#).unwrap();
        assert!(users[0].email_verified && !users[1].email_verified);
        assert_eq!(users[1].picture.as_deref(), Some("https://p"));
        assert_eq!(esc("<a href='x'>&"), "&lt;a href=&#39;x&#39;&gt;&amp;");
    }
}
