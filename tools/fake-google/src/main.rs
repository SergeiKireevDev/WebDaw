//! `fake-google`: run the stand-in for Google's OAuth 2.0 sign-in (see lib.rs and README.md).

use fake_google::{default_users, router, Config, FakeUser};

const USAGE: &str = "fake-google - a stand-in for Google's OAuth 2.0 sign-in, for demos and tests

USAGE:
  fake-google [--port 8099] [--host 127.0.0.1] [--public-url URL]
              [--client-id web-daw-demo] [--client-secret web-daw-demo-secret]
              [--redirect-uri URI[,URI…]] [--users FILE.json]

  --public-url     the address browsers reach this fake at (only for the printed hints)
  --redirect-uri   the redirect URIs to accept (default: any http(s) address)
  --users          accounts to offer: [{\"email\", \"name\", \"picture\"?, \"email_verified\"?}]
                   (default: Ada Lovelace, Alan Turing, Grace Hopper at example.com)";

fn main() {
    let mut flags = std::collections::HashMap::new();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.strip_prefix("--") {
            Some("help") | None => {
                println!("{USAGE}");
                return;
            }
            Some(k) => match k.split_once('=') {
                Some((k, v)) => {
                    flags.insert(k.to_string(), v.to_string());
                }
                None => {
                    flags.insert(k.to_string(), args.next().unwrap_or_default());
                }
            },
        }
    }
    let get = |k: &str, d: &str| flags.get(k).cloned().unwrap_or_else(|| d.to_string());
    let users = match flags.get("users") {
        Some(f) => match std::fs::read_to_string(f).map_err(|e| e.to_string()).and_then(|s| serde_json::from_str::<Vec<FakeUser>>(&s).map_err(|e| e.to_string())) {
            Ok(u) => u.into_iter().map(|u| FakeUser { email: u.email.to_lowercase(), ..u }).collect(),
            Err(e) => {
                eprintln!("fake-google: cannot read {f}: {e}");
                std::process::exit(1);
            }
        },
        None => default_users(),
    };
    let host = get("host", "127.0.0.1");
    let port: u16 = get("port", "8099").parse().unwrap_or(8099);
    let public = get("public-url", &format!("http://{host}:{port}")).trim_end_matches('/').to_string();
    let cfg = Config {
        client_id: get("client-id", "web-daw-demo"),
        client_secret: get("client-secret", "web-daw-demo-secret"),
        redirect_uris: flags.get("redirect-uri").map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default(),
        users,
    };
    println!("fake-google on {host}:{port} (browsers: {public})");
    println!("  accounts: {}", cfg.users.iter().map(|u| u.email.as_str()).collect::<Vec<_>>().join(", "));
    println!("  start daw with:");
    println!("    daw serve --oauth-client-id {} --oauth-client-secret {} \\", cfg.client_id, cfg.client_secret);
    println!("      --oauth-auth-url {public}/o/oauth2/v2/auth \\");
    println!("      --oauth-token-url http://127.0.0.1:{port}/token --oauth-userinfo-url http://127.0.0.1:{port}/v1/userinfo");
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    rt.block_on(async move {
        let listener = match tokio::net::TcpListener::bind((host.as_str(), port)).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("fake-google: cannot listen on {host}:{port}: {e}");
                std::process::exit(1);
            }
        };
        axum::serve(listener, router(cfg)).await.expect("server");
    });
}
