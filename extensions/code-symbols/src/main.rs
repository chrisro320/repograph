mod extract;
mod imports;
mod languages;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use serde_json::value::RawValue;
use std::{env, fs::File, io::{self, BufRead, BufReader, Read, Write}, path::Path, process::{Child, ChildStdout, Command, Stdio}};

const WIRE: usize = 4 << 20;

struct Worker { child: Child, reader: BufReader<ChildStdout> }

impl Worker {
    fn start(root: &Path) -> io::Result<Self> {
        let mut child = Command::new(env::current_exe()?).arg(root).arg("--worker").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let reader = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, reader })
    }

    fn file(&mut self, path: &str) -> io::Result<Option<Box<RawValue>>> {
        let input = self.child.stdin.as_mut().unwrap();
        serde_json::to_writer(&mut *input, path)?;
        input.write_all(b"\n")?;
        let mut reply = String::new();
        self.reader.read_line(&mut reply)?;
        if reply.pop() != Some('\n') { return Err(io::ErrorKind::UnexpectedEof.into()); }
        if reply == "null" { Ok(None) } else { Ok(Some(RawValue::from_string(reply)?)) }
    }
}

impl Drop for Worker {
    fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}

#[derive(Deserialize)]
struct Hello { protocol_version: u32, required_capabilities: Vec<String>, optional_capabilities: Vec<String> }
#[derive(Deserialize)]
struct Input { path: String, sha256: String }
#[derive(Deserialize)]
struct Batch { files: Vec<Input> }

struct Session<'a> { root: &'a Path, ready: bool, worker: Option<Worker> }

type Failure = (&'static str, &'static str);
const INVALID: Failure = ("invalid_source", "Invalid extractor request");
const QUOTA: Failure = ("quota_exceeded", "Reduce the extraction batch size");

#[derive(Serialize)]
#[serde(untagged)]
enum Payload { Hello(Value), Batch { items: Vec<Box<RawValue>> } }

#[derive(Serialize)]
struct Success { id: u64, ok: bool, result: Payload }

impl Session<'_> {
    fn call(&mut self, method: &str, params: Value) -> Result<Payload, Failure> {
        match method {
            "handshake" => {
                self.ready = false;
                let h: Hello = serde_json::from_value(params).map_err(|_| INVALID)?;
                if h.protocol_version != 1 || h.required_capabilities.iter().any(|c| c != "worktree_file") {
                    return Err(("unsupported_capability", "Requires extractor protocol 1 and worktree files"));
                }
                self.ready = true;
                Ok(Payload::Hello(json!({"protocol_version":1,"capabilities":["worktree_file"],"ignored_optional_capabilities":h.optional_capabilities.into_iter().filter(|c| c != "worktree_file").collect::<Vec<_>>() })))
            }
            "extract_batch" if self.ready => {
                if params["source"]["kind"] != "worktree_file" { return Err(INVALID); }
                let batch: Batch = serde_json::from_value(params).map_err(|_| INVALID)?;
                if batch.files.len() > 128 { return Err(QUOTA); }
                let mut items = Vec::new();
                let mut bytes = 128;
                for f in batch.files {
                    if f.sha256.len() != 64 || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit()) || !extract::valid_path(&f.path) { return Err(INVALID); }
                    if self.worker.is_none() { self.worker = Some(Worker::start(self.root).map_err(|_| INVALID)?); }
                    match self.worker.as_mut().unwrap().file(&f.path) {
                        Ok(Some(item)) => {
                            bytes += item.get().len() + 1;
                            if bytes >= WIRE { return Err(QUOTA); }
                            items.push(item);
                        }
                        Ok(_) => (),
                        Err(_) => self.worker = None,
                    }
                }
                Ok(Payload::Batch { items })
            }
            "extract_batch" => Err(INVALID),
            _ => Err(("unknown_method", "Unknown extractor method")),
        }
    }
}

fn send(out: &mut impl Write, value: &impl Serialize) -> io::Result<()> {
    serde_json::to_writer(&mut *out, value)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn main() -> io::Result<()> {
    let root = env::args_os().nth(1).ok_or(io::ErrorKind::InvalidInput)?;
    let root = Path::new(&root);
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    if env::args_os().nth(2).as_deref() == Some("--worker".as_ref()) {
        let mut engine = extract::Engine::default();
        let dir = File::open(root)?;
        for line in input.lines() {
            let path: String = serde_json::from_str(&line?)?;
            nix::unistd::alarm::set(2);
            let item = engine.file(&dir, &path);
            nix::unistd::alarm::cancel();
            send(&mut out, &item)?;
        }
    } else {
        let mut session = Session { root, ready: false, worker: None };
        let mut line = Vec::new();
        loop {
            line.clear();
            if (&mut input).take(WIRE as u64 + 1).read_until(b'\n', &mut line)? == 0 { break; }
            if line.len() > WIRE { send(&mut out, &json!({"id":null,"ok":false,"error":{"code":QUOTA.0,"message":QUOTA.1}}))?; break; }
            let mut q: Value = serde_json::from_slice(&line).unwrap_or_default();
            let params = q.get_mut("params").map(Value::take).unwrap_or_default();
            let result = q["method"].as_str().zip(q["id"].as_u64()).ok_or(INVALID).and_then(|(m,_)| session.call(m, params));
            match result {
                Ok(result) => send(&mut out, &Success { id: q["id"].as_u64().unwrap(), ok: true, result })?,
                Err((code,message)) => send(&mut out, &json!({"id":q["id"].as_u64(),"ok":false,"error":{"code":code,"message":message}}))?,
            }
        }
    }
    Ok(())
}
