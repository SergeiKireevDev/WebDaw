//! Proposals are kept outside the song and undo history. Only an authenticated
//! project editor can promote one. A webhook gets one key for one branch.
use super::{as_object, auth, deliver, ie, random_key, ApiError, App, BranchChoice, BranchList, BranchProposals, CommandResults, SliceBranch, SliceBranchStatus as Status, SliceSpec, SliceTake};
use crate::model::Project;
use crate::time::{format_pos, parse_pos};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

// The key is never part of a public SliceBranch, project or broadcast.
#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    group: SliceBranch,
    key: String,
}
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Book(Vec<Entry>);
const FILE: &str = ".mix-branches.json";
impl Book {
    pub(crate) fn open(dir: &Path) -> Self {
        std::fs::read(dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    fn save(&self, app: &App) -> std::io::Result<()> {
        use std::io::Write;
        let tmp = app.dir.join(format!("{FILE}.{}", random_key()));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(&serde_json::to_vec(self)?)?;
        std::fs::rename(tmp, app.dir.join(FILE))?;
        app.emit(json!({"type":"branches"}));
        Ok(())
    }
}

pub(super) fn list(app: &App) -> BranchList {
    let agent = app.webhook.lock().unwrap().is_some();
    let groups = app.branches.lock().unwrap().0.iter().map(|e| e.group.clone()).collect();
    BranchList { agent, groups }
}

fn command(spec: &SliceSpec, i: usize, seed: u32) -> Value {
    json!({"cmd":"vary_slice","from":spec.from,"to":spec.to,"tracks":spec.tracks,
        "tone":spec.tone,"melody":spec.melody,"variant":i+1,"seed":seed})
}
fn check(p: &Project, cmd: &Value) -> Result<(), String> {
    crate::commands::apply_command(&mut p.clone(), cmd).map(|_| ())
}

pub(super) fn create(app: Arc<App>, actor: &str, mut spec: SliceSpec) -> Result<SliceBranch, ApiError> {
    let p = app.project();
    if u64::try_from(spec.revision).ok() != Some(p.revision) {
        return Err(ApiError::conflict("The song changed. Select the slice again."));
    }
    let count = *spec.count.get_or_insert(4);
    let agent = *spec.agent.get_or_insert(true);
    if !(1..=8).contains(&count) || spec.tracks.len() > 128 || spec.text.as_deref().unwrap_or_default().chars().count() > 2000 {
        return Err(ApiError::bad_request("Choose 1–8 variations, at most 128 tracks and up to 2000 characters."));
    }
    check(&p, &command(&spec, 0, 0)).map_err(ApiError::bad_request)?;
    let url = app.webhook.lock().unwrap().clone();
    if agent && url.is_none() {
        return Err(ApiError::bad_request("Connect an agent webhook or choose Local."));
    }
    let id = random_key();
    let key = if agent { random_key() } else { String::new() };
    let seed = u32::from_str_radix(&id[..8], 16).unwrap();
    let (status, takes) = if agent {
        (Status::Pending, vec![])
    } else {
        (Status::Ready, (0..count as usize).map(|i| SliceTake { name: None, command: as_object(command(&spec, i, seed)) }).collect())
    };
    let group = SliceBranch { id: id.clone(), spec: spec.clone(), status, error: None, takes };
    {
        let mut book = app.branches.lock().unwrap();
        if book.0.len() >= 64 {
            return Err(ApiError::bad_request("Discard a branch group before creating more (64 maximum)."));
        }
        book.0.push(Entry { group: group.clone(), key: key.clone() });
        if let Err(e) = book.save(&app) {
            book.0.pop();
            return Err(ie(e));
        }
    }
    // Queue before delivery: a fast agent can reply before the webhook responds.
    if let Some(url) = url.filter(|_| agent) {
        let a = parse_pos(&json!(spec.from), p.meter()).unwrap();
        let b = parse_pos(&json!(spec.to), p.meter()).unwrap();
        let sources: Vec<_> = p.tracks.iter().filter(|t| spec.tracks.contains(&t.id)).map(|t| {
            let clips: Vec<_> = t.clips.iter().filter(|c| !c.muted && c.start < b && c.start+c.length > a).take(4)
                .map(|c| json!({"name":c.name,"start":c.start,"loop":c.loop_length,"notes":c.notes.iter().take(16).map(|n| [n.start,n.pitch as i64,n.length]).collect::<Vec<_>>()})).collect();
            json!({"id":t.id,"name":t.name,"kind":t.instrument.as_ref().map(|d| d.kind.as_str()).unwrap_or("audio"),"clips":clips})
        }).collect();
        let callback = format!("{}/branches/{id}", app.hooks_url);
        let payload = json!({"event":"mix_branch","id":id,"text":spec.text.as_deref().unwrap_or_default(),"author":actor,
            "project":{"id":app.id,"name":p.name,"revision":p.revision,"tempo":p.tempo,"time_sig":p.time_sig,"ppq":crate::time::PPQ},
            "target":{"kind":"range","from":spec.from,"to":spec.to,"from_pos":format_pos(a,p.meter()),"to_pos":format_pos(b,p.meter()),"tracks":spec.tracks},
            "count":count,"tone":spec.tone,"melody":spec.melody,"sources":sources,"callback":{"url":callback,"key":key}});
        tokio::task::spawn_blocking(move || {
            if let Err(e) = deliver(&url, &payload) {
                let mut book = app.branches.lock().unwrap();
                if let Some(row) = book.0.iter_mut().find(|r| r.group.id == id && r.group.status == Status::Pending) {
                    row.group.status = Status::Failed;
                    row.group.error = Some(e);
                    // A timed-out request may still complete. Keep its capability.
                    let _ = book.save(&app);
                }
            }
        });
    }
    Ok(group)
}

fn proposals(p: &Project, spec: &SliceSpec, body: &BranchProposals) -> Result<Vec<SliceTake>, String> {
    let count = spec.count.unwrap_or(4) as usize;
    let ideas = body.takes.as_ref().filter(|a| a.len() == count).ok_or_else(|| format!("Return exactly {count} takes"))?;
    let mut takes: Vec<SliceTake> = vec![];
    for (i, proposal) in ideas.iter().enumerate() {
        let mut idea = proposal.clone();
        let name = idea.remove("name").and_then(|n| n.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty() && s.chars().count() <= 60).ok_or("Each take needs a short name (1–60 characters)")?;
        let mut cmd = command(spec, i, 0);
        cmd["idea"] = Value::Object(idea);
        if takes.iter().any(|t| t.command["idea"] == cmd["idea"]) {
            return Err("The takes must be different".into());
        }
        check(p, &cmd).map_err(|e| format!("Take {}: {e}", i + 1))?;
        takes.push(SliceTake { name: Some(name), command: as_object(cmd) });
    }
    Ok(takes)
}

pub(super) fn refused() -> ApiError {
    ApiError::forbidden("Unknown branch or wrong callback key")
}

pub(super) fn complete(app: &App, id: &str, body: BranchProposals) -> Result<(), ApiError> {
    let valid = |e: &Entry| e.group.id == id && !e.key.is_empty() && auth::same_secret(&body.key, &e.key);
    let spec = {
        let book = app.branches.lock().unwrap();
        book.0.iter().find(|e| valid(e)).ok_or_else(refused)?.group.spec.clone()
    };
    let error = body.error.as_ref().map(|s| s.chars().take(500).collect::<String>());
    let takes = if error.is_some() { vec![] } else { proposals(&app.project(), &spec, &body).map_err(ApiError::bad_request)? };
    // Validate outside the lock, then check again in case of discard or concurrent completion.
    let mut book = app.branches.lock().unwrap();
    let i = book.0.iter().position(valid).ok_or_else(refused)?;
    let old = book.0[i].clone();
    let row = &mut book.0[i];
    row.key.clear();
    row.group.status = if error.is_some() { Status::Failed } else { Status::Ready };
    row.group.error = error;
    row.group.takes = takes;
    if let Err(e) = book.save(app) {
        book.0[i] = old;
        return Err(ie(e));
    }
    Ok(())
}

pub(super) fn discard(app: &App, id: &str) -> Result<(), ApiError> {
    let mut book = app.branches.lock().unwrap();
    if let Some(i) = book.0.iter().position(|e| e.group.id == id) {
        let removed = book.0.remove(i);
        if let Err(e) = book.save(app) {
            book.0.insert(i, removed);
            return Err(ie(e));
        }
    }
    Ok(())
}

pub(super) fn apply(app: &App, id: &str, actor: &str, body: BranchChoice) -> Result<CommandResults, ApiError> {
    let mut book = app.branches.lock().unwrap();
    let i = book.0.iter().position(|e| e.group.id == id).ok_or_else(|| ApiError::not_found("This branch is no longer available"))?;
    let group = &book.0[i].group;
    let n = body.take;
    if n < 1 || n > group.takes.len() as i64 {
        return Err(ApiError::bad_request("Choose a completed take"));
    }
    let take = &group.takes[n as usize - 1];
    let label = format!("Apply branch {n} · {}", take.name.as_deref().unwrap_or("Full mix"));
    let rev = u64::try_from(body.expected_revision).map_err(|_| ApiError::bad_request("Invalid revision"))?;
    let result = app.apply(&[Value::Object(take.command.clone())], actor, &label, false, Some(rev)).map_err(|e| {
        if app.project().revision != rev { ApiError::conflict(e.message) } else { ApiError::bad_request(e.message) }
    })?;
    book.0.remove(i);
    if let Err(e) = book.save(app) {
        eprintln!("could not retire branch: {e}");
    }
    serde_json::from_value(result).map_err(ie)
}
