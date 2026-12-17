//! Signing in: session cookies, and the OAuth 2.0 authorization-code flow (Google's, or any
//! provider with the same endpoints).

use axum::http::{header, HeaderMap};

pub const SESSION_COOKIE: &str = "daw_session";
pub const OAUTH_COOKIE: &str = "daw_oauth";

pub const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const GOOGLE_USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";

/// The OAuth 2.0 identity provider people sign in with (Google's authorization-code flow).
/// Built from the server's configuration; every endpoint can point elsewhere (a self-hosted
/// identity provider, or a stand-in like `tools/fake-google` for demos).
#[derive(Clone, Debug)]
pub struct OAuthProvider {
    pub client_id: String,
    pub client_secret: String,
    /// Where the browser is sent to sign in (reached by the browser).
    pub auth_url: String,
    /// Where the code is exchanged for a token (reached by this server).
    pub token_url: String,
    /// Where the token is exchanged for the profile (reached by this server).
    pub userinfo_url: String,
}

impl OAuthProvider {
    /// Google's own endpoints.
    pub fn google(client_id: &str, client_secret: &str) -> OAuthProvider {
        OAuthProvider {
            client_id: client_id.to_string(),
            client_secret: client_secret.to_string(),
            auth_url: GOOGLE_AUTH_URL.to_string(),
            token_url: GOOGLE_TOKEN_URL.to_string(),
            userinfo_url: GOOGLE_USERINFO_URL.to_string(),
        }
    }

    /// Where to send the browser to sign in.
    pub fn consent_url(&self, redirect_uri: &str, state: &str) -> String {
        format!(
            "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&prompt=select_account",
            self.auth_url,
            encode(&self.client_id),
            encode(redirect_uri),
            encode("openid email profile"),
            encode(state)
        )
    }

    /// Exchange the code Google sent back for the user's profile. Blocking (network).
    pub fn profile(&self, code: &str, redirect_uri: &str) -> Result<Profile, String> {
        let agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(15)).build();
        let token: serde_json::Value = agent
            .post(&self.token_url)
            .send_form(&[("code", code), ("client_id", &self.client_id), ("client_secret", &self.client_secret), ("redirect_uri", redirect_uri), ("grant_type", "authorization_code")])
            .map_err(|e| match e {
                ureq::Error::Status(code, r) => format!("the identity provider refused the sign-in (HTTP {code}: {})", r.into_string().unwrap_or_default().chars().take(200).collect::<String>()),
                e => format!("the identity provider could not be reached: {e}"),
            })?
            .into_string()
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .ok_or("the identity provider's answer was not understood")?;
        let access = token.get("access_token").and_then(|v| v.as_str()).ok_or("the identity provider gave no access token")?;
        let info: serde_json::Value = agent
            .get(&self.userinfo_url)
            .set("Authorization", &format!("Bearer {access}"))
            .call()
            .map_err(|e| format!("the identity provider did not give the profile: {e}"))?
            .into_string()
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .ok_or("the identity provider's profile was not understood")?;
        let s = |k: &str| info.get(k).and_then(|v| v.as_str()).map(|v| v.to_string());
        Ok(Profile {
            sub: s("sub").ok_or("the profile had no account id")?,
            email: s("email").ok_or("the profile had no email address")?,
            email_verified: info.get("email_verified").and_then(|v| v.as_bool().or_else(|| v.as_str().map(|s| s == "true"))).unwrap_or(false),
            name: s("name"),
            picture: s("picture"),
        })
    }
}

#[derive(Debug, Clone)]
pub struct Profile {
    pub sub: String,
    pub email: String,
    pub email_verified: bool,
    pub name: Option<String>,
    pub picture: Option<String>,
}

/// Percent-encode for a URL query value.
pub fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Decode a percent-encoded query value ('+' is a space).
pub fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (b[i], hex) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
                continue;
            }
            (b'+', _) => out.push(b' '),
            (c, _) => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A cookie's value from the request.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|kv| {
        let (k, v) = kv.trim().split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

/// A `Set-Cookie` value: HttpOnly, SameSite=Lax, Secure when the server is reached over HTTPS.
/// How long the browser keeps the session cookie: the most browsers allow (400 days). The
/// server's own expiry (30 days after the last use, see `db::SESSION_DAYS`) decides whether the
/// session is still valid, so someone who keeps using the app stays signed in.
pub const SESSION_COOKIE_MAX_AGE: i64 = 400 * 86400;

pub fn set_cookie(name: &str, value: &str, max_age: i64, path: &str, secure: bool) -> String {
    format!("{name}={value}; Path={path}; Max-Age={max_age}; HttpOnly; SameSite=Lax{}", if secure { "; Secure" } else { "" })
}

/// Only a path on this server is a place to return to after signing in.
pub fn safe_next(next: &str) -> String {
    let ok = next.starts_with('/') && !next.starts_with("//") && !next.starts_with("/\\") && !next.chars().any(|c| c.is_control());
    if ok { next.to_string() } else { "/".to_string() }
}

/// Compare secrets without telling how much of them matched by the time it takes.
pub fn same_secret(given: &str, expected: &str) -> bool {
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    if a.len() != b.len() || b.is_empty() {
        return false;
    }
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_encoding_round_trips() {
        for s in ["plain", "a b&c=d/é", "%", "100%", "a+b"] {
            assert_eq!(decode(&encode(s)), s);
        }
        assert_eq!(decode("a+b%20c"), "a b c");
        assert_eq!(decode("50%"), "50%");
        assert_eq!(decode("%zz"), "%zz");
    }

    #[test]
    fn next_must_stay_on_this_server() {
        assert_eq!(safe_next("/p/abc?x=1"), "/p/abc?x=1");
        for bad in ["https://evil.example", "//evil.example", "/\\evil", "", "p/abc"] {
            assert_eq!(safe_next(bad), "/", "{bad}");
        }
    }

    #[test]
    fn cookies_are_found_among_others() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, "a=1; daw_session=xyz; b=2".parse().unwrap());
        assert_eq!(cookie(&h, "daw_session").as_deref(), Some("xyz"));
        assert_eq!(cookie(&h, "c"), None);
        assert!(set_cookie("n", "v", 10, "/", true).ends_with("; Secure"));
        assert!(same_secret("abc", "abc") && !same_secret("abd", "abc") && !same_secret("", ""));
    }
}
