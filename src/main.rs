use daw::app::App;
use daw::render::{render, RenderOpts};
use daw::store::Store;
use daw::{analyze, server, wav};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};

const USAGE: &str = "daw - web DAW server

USAGE:
  daw serve  [--project DIR] [--port 7890] [--host 127.0.0.1] [--token T] [--web DIR] [--webhook URL]
      Run the server: web UI, REST API, WebSocket and MCP endpoint (POST /mcp).
      Comments made in the UI are posted as JSON to the webhook: --webhook, then $DAW_WEBHOOK,
      then the project's .webhook file (written when the address is set from the UI).
  daw mcp    [--url http://127.0.0.1:7890] [--token T] [--actor NAME]
      MCP over stdio, bridged to a running server (for agents that launch a local command).
  daw call   TOOL [JSON_ARGS] [--url URL] [--token T] [--actor NAME] [--out FILE]
      Call one tool on a running server and print the result. --out saves a returned image.
  daw render [--project DIR] [--out FILE] [--oversample 2] [--bits 24]
      Render a project folder to WAV without a server.

The token defaults to $DAW_TOKEN, then the project's .token file (created on first serve).";

struct Args {
    pos: Vec<String>,
    flags: std::collections::HashMap<String, String>,
}

fn parse_args() -> Args {
    let mut pos = vec![];
    let mut flags = std::collections::HashMap::new();
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        if let Some(k) = a.strip_prefix("--") {
            match k.split_once('=') {
                Some((k, v)) => {
                    flags.insert(k.to_string(), v.to_string());
                }
                None => {
                    let v = it.next().unwrap_or_default();
                    flags.insert(k.to_string(), v);
                }
            }
        } else {
            pos.push(a);
        }
    }
    Args { pos, flags }
}

fn random_token() -> String {
    let mut bytes = [0u8; 24];
    let ok = std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes)).is_ok();
    if !ok {
        // fallback: time and address entropy (still unpredictable enough for a local dev token)
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = ((t >> (i % 16 * 8)) as u8) ^ (i as u8).wrapping_mul(151) ^ (std::process::id() as u8);
        }
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn resolve_token(flag: Option<&String>, project: &Path, create: bool) -> String {
    if let Some(t) = flag.filter(|t| !t.is_empty()) {
        return t.clone();
    }
    if let Ok(t) = std::env::var("DAW_TOKEN") {
        if !t.is_empty() {
            return t;
        }
    }
    let file = project.join(".token");
    if let Ok(t) = std::fs::read_to_string(&file) {
        if !t.trim().is_empty() {
            return t.trim().to_string();
        }
    }
    if create {
        let t = random_token();
        let _ = std::fs::write(&file, &t);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        }
        return t;
    }
    String::new()
}

fn resolve_webhook(flag: Option<&String>, project: &Path) -> anyhow::Result<Option<String>> {
    let given = flag.cloned().filter(|u| !u.trim().is_empty()).or_else(|| std::env::var("DAW_WEBHOOK").ok().filter(|u| !u.trim().is_empty()));
    match given {
        Some(u) => daw::app::check_webhook(&u).map_err(|e| anyhow::anyhow!(e)),
        // a file that no longer holds an address is ignored rather than fatal: the UI can set a new one
        None => Ok(std::fs::read_to_string(project.join(".webhook")).ok().and_then(|u| daw::app::check_webhook(&u).ok().flatten())),
    }
}

fn main() {
    let args = parse_args();
    let cmd = args.pos.first().map(|s| s.as_str()).unwrap_or("");
    let project = PathBuf::from(args.flags.get("project").cloned().unwrap_or_else(|| "projects/default".into()));
    // plugin child processes: these load plugin code so the server never has to
    if matches!(cmd, "plugin-scan" | "plugin-host" | "plugin-presets" | "plugin-preset") {
        let result = match (cmd, &args.pos[1..]) {
            ("plugin-scan", [file]) => daw::clap_host::child_scan(Path::new(file)),
            ("plugin-presets", [file]) => daw::clap_host::child_presets(Path::new(file)),
            ("plugin-preset", [file, kind, preset, out]) => daw::clap_host::child_preset(Path::new(file), kind, Path::new(preset), Path::new(out)),
            ("plugin-host", [file, kind, sr, socket]) => daw::clap_host::child_host(Path::new(file), kind, sr.parse().unwrap_or(48000.0), Path::new(socket)),
            _ => Err("internal command; not meant to be run by hand".to_string()),
        };
        if let Err(e) = result {
            eprintln!("daw {cmd}: {e}");
            std::process::exit(1);
        }
        return;
    }
    daw::clap_host::add_search_dirs(vec![project.join("plugins")]);
    std::env::set_var("DAW_CLAP_DIRS", project.join("plugins"));
    if std::env::var("DAW_CLAP_INPROCESS").map(|v| v != "1").unwrap_or(true) {
        if let Ok(exe) = std::env::current_exe() {
            daw::clap_host::use_sandbox(exe);
        }
    }
    let result = match cmd {
        "serve" => serve(&args, &project),
        "mcp" => mcp_stdio(&args, &project),
        "call" => call(&args, &project),
        "render" => render_cli(&args, &project),
        _ => {
            println!("{USAGE}");
            Ok(())
        }
    };
    if let Err(e) = result {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}

fn serve(args: &Args, project: &Path) -> anyhow::Result<()> {
    let store = Store::open(project)?;
    let token = resolve_token(args.flags.get("token"), project, true);
    let host = args.flags.get("host").cloned().unwrap_or_else(|| "127.0.0.1".into());
    let port: u16 = args.flags.get("port").and_then(|p| p.parse().ok()).unwrap_or(7890);
    let web = PathBuf::from(args.flags.get("web").cloned().unwrap_or_else(|| "web".into()));
    let webhook = resolve_webhook(args.flags.get("webhook"), project)?;
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async move {
        let app = App::new(store, web, token.clone());
        *app.webhook.lock().unwrap() = webhook;
        // a server listening on every address is reached locally through the loopback one
        let local = if host == "0.0.0.0" || host == "::" { "127.0.0.1" } else { host.as_str() };
        *app.local_url.lock().unwrap() = if local.contains(':') { format!("http://[{local}]:{port}") } else { format!("http://{local}:{port}") };
        let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await.map_err(|e| anyhow::anyhow!("cannot listen on {host}:{port}: {e}"))?;
        println!("Web DAW serving project {}", project.display());
        println!("  UI:   http://{host}:{port}/?token={token}");
        println!("  MCP:  http://{host}:{port}/mcp   (Authorization: Bearer {token})");
        println!("  Docs: http://{host}:{port}/llms.txt");
        axum::serve(listener, server::router(app)).await?;
        Ok(())
    })
}

fn base_url(args: &Args) -> String {
    args.flags.get("url").cloned().unwrap_or_else(|| "http://127.0.0.1:7890".into()).trim_end_matches('/').to_string()
}

fn post(url: &str, token: &str, body: &str) -> anyhow::Result<(u16, String)> {
    let resp = ureq::post(url).set("Authorization", &format!("Bearer {token}")).set("Content-Type", "application/json").send_string(body);
    match resp {
        Ok(r) => {
            let status = r.status();
            Ok((status, r.into_string()?))
        }
        Err(ureq::Error::Status(code, r)) => Ok((code, r.into_string().unwrap_or_default())),
        Err(e) => Err(anyhow::anyhow!("cannot reach the server at {url}: {e}. Is `daw serve` running?")),
    }
}

/// Bridge newline-delimited JSON-RPC on stdin/stdout to the server's /mcp endpoint.
fn mcp_stdio(args: &Args, project: &Path) -> anyhow::Result<()> {
    let token = resolve_token(args.flags.get("token"), project, false);
    let actor = args.flags.get("actor").cloned().unwrap_or_else(|| "agent".into());
    let url = format!("{}/mcp?actor={}", base_url(args), actor);
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match post(&url, &token, &line) {
            Ok((202, _)) => continue,
            Ok((200, body)) => body,
            Ok((code, body)) => {
                let id = serde_json::from_str::<serde_json::Value>(&line).ok().and_then(|v| v.get("id").cloned());
                match id {
                    Some(id) => serde_json::json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": format!("server returned HTTP {code}: {body}")}}).to_string(),
                    None => continue,
                }
            }
            Err(e) => {
                let id = serde_json::from_str::<serde_json::Value>(&line).ok().and_then(|v| v.get("id").cloned());
                match id {
                    Some(id) => serde_json::json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": e.to_string()}}).to_string(),
                    None => continue,
                }
            }
        };
        writeln!(stdout, "{}", reply.trim())?;
        stdout.flush()?;
    }
    Ok(())
}

fn call(args: &Args, project: &Path) -> anyhow::Result<()> {
    let tool = args.pos.get(1).ok_or_else(|| anyhow::anyhow!("usage: daw call TOOL [JSON_ARGS]"))?;
    let mut body: serde_json::Value = match args.pos.get(2) {
        Some(s) if s == "-" => {
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text)?;
            serde_json::from_str(&text).map_err(|e| anyhow::anyhow!("stdin is not valid JSON: {e}"))?
        }
        Some(s) => serde_json::from_str(s).map_err(|e| anyhow::anyhow!("arguments are not valid JSON: {e}"))?,
        None => serde_json::json!({}),
    };
    if let Some(a) = args.flags.get("actor") {
        body["actor"] = serde_json::json!(a);
    }
    let token = resolve_token(args.flags.get("token"), project, false);
    let (code, text) = post(&format!("{}/api/tool/{}", base_url(args), tool), &token, &body.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::json!({"error": text}));
    if code != 200 {
        anyhow::bail!("{}", v.get("error").and_then(|e| e.as_str()).unwrap_or("request failed"));
    }
    println!("{}", v.get("text").and_then(|t| t.as_str()).unwrap_or("").trim_end());
    if let Some(img) = v.get("image_png_base64").and_then(|i| i.as_str()) {
        use base64::Engine as _;
        let out = args.flags.get("out").cloned().unwrap_or_else(|| format!("{tool}.png"));
        std::fs::write(&out, base64::engine::general_purpose::STANDARD.decode(img)?)?;
        println!("image saved to {out}");
    }
    Ok(())
}

fn render_cli(args: &Args, project: &Path) -> anyhow::Result<()> {
    let store = Store::open(project)?;
    let p = store.project.clone();
    let mut opts = RenderOpts::full(&p);
    if let Some(os) = args.flags.get("oversample").and_then(|s| s.parse().ok()) {
        opts.oversample = os;
    }
    let depth = wav::BitDepth::parse(args.flags.get("bits").map(|s| s.as_str()).unwrap_or("24")).ok_or_else(|| anyhow::anyhow!("--bits must be 16, 24 or 32f"))?;
    let started = std::time::Instant::now();
    let r = render(&p, project, &opts);
    let render_secs = started.elapsed().as_secs_f64();
    let out = PathBuf::from(args.flags.get("out").cloned().unwrap_or_else(|| project.join("renders").join("render.wav").display().to_string()));
    std::fs::write(&out, wav::encode(&r.frames, r.sample_rate, depth, true))?;
    let a = analyze::analyze(&r.frames, r.sample_rate);
    println!("rendered {} ({:.1}s of audio in {:.2}s, {:.0}x real time; analysis and file writing took {:.2}s more)", out.display(), a.duration_s, render_secs, a.duration_s / render_secs.max(1e-9), started.elapsed().as_secs_f64() - render_secs);
    println!("{:.1} LUFS integrated, true peak {:.2} dBTP", a.lufs_integrated, a.true_peak_db);
    Ok(())
}
