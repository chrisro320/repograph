use repograph_core::plugins::Program;
use std::{io, net::{IpAddr, Ipv4Addr, SocketAddr}, path::{Path, PathBuf}, sync::Arc, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, copy_bidirectional}, net::{TcpStream, UnixListener, UnixStream, lookup_host}, task::{JoinHandle, JoinSet}, time::timeout};

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !v.is_private() && !v.is_loopback() && !v.is_link_local() && !v.is_documentation()
                && a != 0 && a < 224 && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19)) && !(a == 192 && (b == 0 || (b == 88 && c == 99)))
        }
        IpAddr::V6(v) => {
            let [a,b,..] = v.segments();
            a & 0xe000 == 0x2000 && a != 0x2002 && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
        }
    }
}
fn routed(ip: IpAddr) -> bool {
    public(ip) || matches!(ip, IpAddr::V4(v) if v.octets()[0] == 198 && matches!(v.octets()[1], 18 | 19))
}
fn destination<'a>(header: &'a [u8], domains: &[String], endpoints: &[String]) -> Option<(&'a str, u16, bool)> {
    let mut fields = std::str::from_utf8(header).ok()?.split("\r\n").next()?.split(' ');
    if fields.next()? != "CONNECT" { return None; }
    let target = fields.next()?;
    if !matches!(fields.next()?, "HTTP/1.1" | "HTTP/1.0") || fields.next().is_some() { return None; }
    let (host, port) = target.rsplit_once(':')?;
    let port = port.parse::<u16>().ok().filter(|p| *p > 0)?;
    if endpoints.iter().any(|e| e.eq_ignore_ascii_case(target)) { return Some((host, port, true)); }
    (port == 443 && domains.iter().any(|d| d.eq_ignore_ascii_case(host))).then_some((host, port, false))
}
async fn tunnel(mut source: UnixStream, domains: &[String], endpoints: &[String]) -> io::Result<()> {
    let mut header = Vec::new();
    let mut input = BufReader::new(&mut source);
    while header.len() < 8192 {
        let remaining = (8192 - header.len()) as u64;
        if (&mut input).take(remaining).read_until(b'\n', &mut header).await? == 0 { return Ok(()); }
        if header.ends_with(b"\r\n\r\n") { break; }
    }
    let target = header.ends_with(b"\r\n\r\n").then(|| destination(&header, domains, endpoints)).flatten();
    let mut remote = None;
    if let Some((host, port, exact)) = target {
        let name = host.trim_start_matches('[').trim_end_matches(']');
        for addr in lookup_host((name, port)).await?.filter(|a| exact || routed(a.ip())) {
            if let Ok(stream) = TcpStream::connect(addr).await { remote = Some(stream); break; }
        }
    }
    let Some(mut remote) = remote else { source.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await?; return Ok(()); };
    remote.write_all(input.buffer()).await?;
    source.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    copy_bidirectional(&mut source, &mut remote).await?;
    Ok(())
}

pub(super) struct Broker { dir: tempfile::TempDir, task: JoinHandle<()> }
impl Broker {
    pub fn for_program(program: &Program, limit: Duration) -> io::Result<Option<Self>> {
        if program.domains.is_empty() && program.endpoints.is_empty() { return Ok(None); }
        Self::open(program.domains.clone(), program.endpoints.clone(), limit).map(Some)
    }
    fn open(domains: Arc<[String]>, endpoints: Arc<[String]>, limit: Duration) -> io::Result<Self> {
        let dir = tempfile::tempdir()?;
        let listener = UnixListener::bind(dir.path().join("connect"))?;
        let task = tokio::spawn(async move {
            let mut active = JoinSet::new();
            loop {
                tokio::select! {
                    Some(_) = active.join_next(), if !active.is_empty() => (),
                    result = listener.accept(), if active.len() < 16 => {
                        let Ok((source, _)) = result else { break };
                        let (domains, endpoints) = (domains.clone(), endpoints.clone());
                        active.spawn(async move { let _ = timeout(limit, tunnel(source, &domains, &endpoints)).await; });
                    }
                }
            }
        });
        Ok(Self { dir, task })
    }
    pub fn socket(&self) -> PathBuf { self.dir.path().join("connect") }
}
impl Drop for Broker { fn drop(&mut self) { self.task.abort(); } }

pub(super) const MOUNTED_NODE: &str = "/run/repograph-node/node";
pub(super) const MOUNTED_ELECTRON: &str = "/run/repograph-node/repograph-desktop";

fn valid_entry(executable: &Path, first_arg: Option<&std::ffi::OsStr>) -> bool {
    let entry = if matches!(executable.to_str(), Some(MOUNTED_NODE | MOUNTED_ELECTRON)) {
        let Some(script) = first_arg.map(Path::new) else { return false; };
        if script.extension().is_none_or(|ext| ext != "mjs") { return false; }
        script
    } else { executable };
    entry.strip_prefix("/plugin").is_ok_and(|relative| relative.file_name().is_some()
        && relative.components().all(|c| matches!(c, std::path::Component::Normal(_))))
}

pub async fn run_bridge(executable: &Path, args: impl Iterator<Item = std::ffi::OsString>) -> io::Result<std::process::ExitCode> {
    let mut args = args.peekable();
    if !valid_entry(executable, args.peek().map(|s| s.as_os_str())) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, repograph_core::tr!("cli.message_211")));
    }
    let endpoint = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).await?;
    let proxy = format!("http://{}", endpoint.local_addr()?);
    let mut child = tokio::process::Command::new(executable).args(args).env("HTTPS_PROXY", &proxy).env("https_proxy", &proxy).env("HTTP_PROXY", &proxy).env("http_proxy", &proxy).env("NODE_USE_ENV_PROXY", "1").kill_on_drop(true).spawn()?;
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            status = child.wait() => return Ok(std::process::ExitCode::from(status?.code().unwrap_or(1) as u8)),
            Some(_) = connections.join_next(), if !connections.is_empty() => (),
            accepted = endpoint.accept(), if connections.len() < 16 => {
                let (mut client, _) = accepted?;
                connections.spawn(async move {
                    if let Ok(mut broker) = UnixStream::connect("/run/repograph-connect").await { let _ = copy_bidirectional(&mut client, &mut broker).await; }
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv6Addr;
    #[test]
    fn bridge_requires_a_package_entry_even_with_a_mounted_interpreter() {
        let valid = |exe: &str, arg: Option<&str>| valid_entry(Path::new(exe), arg.map(std::ffi::OsStr::new));
        assert!(valid("/plugin/bin/tool", None));
        assert!(valid("/plugin/judge.mjs", Some("estimate")));
        for exe in ["/run/repograph-node/repograph-desktop", "/run/repograph-node/node"] {
            assert!(valid(exe, Some("/plugin/judge.mjs")));
            assert!(valid(exe, Some("/plugin/assistant.mjs")));
            assert!(!valid(exe, None));
            for arg in ["--eval", "/plugin", "../judge.mjs", "/plugin/../judge.mjs", "/plugins/judge.mjs", "/plugin/tool", "/input.mjs"] {
                assert!(!valid(exe, Some(arg)), "{arg}");
            }
        }
        for exe in ["/plugin", "/plugin/../bin/sh", "/plugins/tool", "/usr/bin/node", "/run/repograph-node/other", "/run/repograph-node/../node"] {
            assert!(!valid(exe, Some("/plugin/judge.mjs")), "{exe}");
        }
    }
    #[test]
    fn only_declared_public_tls_destinations_are_reachable() {
        let domains = [String::from("models.example.org")];
        assert_eq!(destination(b"CONNECT models.example.org:443 HTTP/1.1\r\n\r\n", &domains, &[]), Some(("models.example.org", 443, false)));
        for header in ["CONNECT other.example.org:443 HTTP/1.1", "CONNECT models.example.org:7878 HTTP/1.1", "GET /api/plugins HTTP/1.1"] { assert!(destination(header.as_bytes(), &domains, &[]).is_none()); }
        for address in ["127.0.0.1", "10.1.2.3", "169.254.1.1", "::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "2002:7f00:1::"] { assert!(!public(address.parse().unwrap())); }
        assert!(public(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
        assert!(routed("198.18.0.50".parse().unwrap()) && routed("198.19.255.1".parse().unwrap()) && !public("198.18.0.50".parse().unwrap()));
        for address in ["127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.1.1", "::1", "198.17.255.1"] { assert_eq!(routed(address.parse().unwrap()), public(address.parse().unwrap())); }
        assert!(public(IpAddr::V6(Ipv6Addr::new(0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111))));
    }
    #[test]
    fn user_added_sources_reach_only_their_exact_host_and_port() {
        let endpoints = [String::from("127.0.0.1:11434"), String::from("[::1]:8080"), String::from("gpu.local:1234")];
        let request = |target: &str| format!("CONNECT {target} HTTP/1.1\r\n\r\n");
        assert_eq!(destination(request("127.0.0.1:11434").as_bytes(), &[], &endpoints), Some(("127.0.0.1", 11434, true)));
        assert_eq!(destination(request("[::1]:8080").as_bytes(), &[], &endpoints), Some(("[::1]", 8080, true)));
        assert_eq!(destination(request("GPU.local:1234").as_bytes(), &[], &endpoints), Some(("GPU.local", 1234, true)));
        for target in ["127.0.0.1:11435", "localhost:11434", "127.0.0.2:11434", "[::1]:8081", "gpu.local:443", "127.0.0.1:7878"] {
            assert!(destination(request(target).as_bytes(), &[], &endpoints).is_none(), "{target}");
        }
        assert!(destination(request("models.example.org:443").as_bytes(), &[], &endpoints).is_none());
    }
}
