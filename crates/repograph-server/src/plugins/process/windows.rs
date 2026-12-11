use super::direct::CommandSpec;
use std::{ffi::{OsStr, c_void}, io, mem::{size_of, size_of_val}, os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle, IntoRawHandle, OwnedHandle}, process::ExitStatusExt}, process::ExitStatus, ptr::{null, null_mut}, time::Duration};
use tokio::net::windows::named_pipe::NamedPipeServer;
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::SECURITY_ATTRIBUTES,
    Storage::FileSystem::{CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_INBOUND, PIPE_ACCESS_OUTBOUND},
    System::{
        JobObjects::{CreateJobObjectW, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JobObjectExtendedLimitInformation, SetInformationJobObject},
        Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS},
        Threading::{CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
            GetExitCodeProcess, InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            PROC_THREAD_ATTRIBUTE_JOB_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject},
    },
};

fn check(result: i32) -> io::Result<()> {
    if result != 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE { return Err(io::Error::last_os_error()); }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

pub(super) struct Job(OwnedHandle);
impl Job {
    fn new() -> io::Result<Self> {
        let job = owned(unsafe { CreateJobObjectW(null(), null()) })?;
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        check(unsafe { SetInformationJobObject(job.as_raw_handle(), JobObjectExtendedLimitInformation, (&raw const limits).cast(), size_of_val(&limits) as u32) })?;
        Ok(Self(job))
    }
}

struct Attributes(Vec<usize>);
impl Attributes {
    fn new() -> io::Result<Self> {
        let mut bytes = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes); }
        if bytes == 0 { return Err(io::Error::last_os_error()); }
        let mut buf = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        check(unsafe { InitializeProcThreadAttributeList(buf.as_mut_ptr().cast(), 2, 0, &mut bytes) })?;
        Ok(Self(buf))
    }

    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST { self.0.as_mut_ptr().cast() }

    fn handles(&mut self, key: u32, handles: &[HANDLE]) -> io::Result<()> {
        check(unsafe { UpdateProcThreadAttribute(self.ptr(), 0, key as usize, handles.as_ptr().cast(), size_of_val(handles), null_mut(), null()) })
    }
}
impl Drop for Attributes {
    fn drop(&mut self) { unsafe { DeleteProcThreadAttributeList(self.ptr()); } }
}

pub(super) struct Child(OwnedHandle);
impl Child {
    pub(super) async fn wait(&self) -> io::Result<ExitStatus> {
        loop {
            match unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    check(unsafe { GetExitCodeProcess(self.0.as_raw_handle(), &mut code) })?;
                    return Ok(ExitStatus::from_raw(code));
                }
                WAIT_TIMEOUT => tokio::time::sleep(Duration::from_millis(10)).await,
                _ => return Err(io::Error::last_os_error()),
            }
        }
    }
}

fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut value: Vec<_> = value.encode_wide().collect();
    if value.contains(&0) { return Err(io::ErrorKind::InvalidInput.into()); }
    value.push(0);
    Ok(value)
}

fn argument(out: &mut Vec<u16>, value: &OsStr) -> io::Result<()> {
    const QUOTE: u16 = b'"' as u16;
    const SLASH: u16 = b'\\' as u16;
    const SPACE: u16 = b' ' as u16;
    if !out.is_empty() { out.push(SPACE); }
    out.push(QUOTE);
    let mut slashes = 0;
    for c in value.encode_wide() {
        match c {
            0 => return Err(io::ErrorKind::InvalidInput.into()),
            SLASH => slashes += 1,
            _ => {
                out.extend(std::iter::repeat_n(SLASH, if c == QUOTE { 2 * slashes + 1 } else { slashes }));
                out.push(c);
                slashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n(SLASH, 2 * slashes));
    out.push(QUOTE);
    Ok(())
}

fn open_child_handle(name: &OsStr, access: u32, share: u32) -> io::Result<OwnedHandle> {
    let name = wide(name)?;
    let attributes = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: null_mut(), bInheritHandle: 1 };
    owned(unsafe { CreateFileW(name.as_ptr(), access, share, &attributes, OPEN_EXISTING, 0, null_mut()) })
}

fn pipe(child_reads: bool) -> io::Result<(NamedPipeServer, OwnedHandle)> {
    let name = format!(r"\\.\pipe\repograph-runner-{}", uuid::Uuid::new_v4());
    let raw_name = wide(OsStr::new(&name))?;
    let mode = if child_reads { PIPE_ACCESS_OUTBOUND } else { PIPE_ACCESS_INBOUND };
    let server = owned(unsafe { CreateNamedPipeW(raw_name.as_ptr(), mode | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
        PIPE_REJECT_REMOTE_CLIENTS, 1, 65_536, 65_536, 0, null()) })?;
    let client = open_child_handle(OsStr::new(&name), if child_reads { GENERIC_READ } else { GENERIC_WRITE }, 0)?;
    let server = unsafe { NamedPipeServer::from_raw_handle(server.into_raw_handle()) }?;
    Ok((server, client))
}

pub(super) fn spawn(spec: &CommandSpec) -> io::Result<(Child, NamedPipeServer, NamedPipeServer, Job)> {
    let job = Job::new()?;
    let (stdin, child_in) = pipe(true)?;
    let (stdout, child_out) = pipe(false)?;
    let child_err = open_child_handle(OsStr::new("NUL"), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE)?;
    let handles = [child_in.as_raw_handle(), child_out.as_raw_handle(), child_err.as_raw_handle()];
    let jobs = [job.0.as_raw_handle()];
    let mut attrs = Attributes::new()?;
    attrs.handles(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles)?;
    attrs.handles(PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
    let mut startup = STARTUPINFOEXW { lpAttributeList: attrs.ptr(), ..Default::default() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    [startup.StartupInfo.hStdInput, startup.StartupInfo.hStdOutput, startup.StartupInfo.hStdError] = handles;
    let executable = wide(spec.executable.as_os_str())?;
    let cwd = wide(spec.cwd.as_os_str())?;
    let mut command = Vec::new();
    for arg in std::iter::once(spec.executable.as_os_str()).chain(spec.args.iter().map(|s| s.as_os_str())) {
        argument(&mut command, arg)?;
    }
    command.push(0);
    let mut env = spec.env.clone();
    env.sort_unstable_by_key(|(key, _)| *key);
    let mut environment = Vec::<u16>::new();
    for (key, value) in env {
        environment.extend(key.encode_utf16());
        environment.push(b'=' as u16);
        environment.extend(wide(&value)?);
    }
    environment.push(0);
    let mut process = PROCESS_INFORMATION::default();
    check(unsafe { CreateProcessW(executable.as_ptr(), command.as_mut_ptr(), null(), null(), 1,
        CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
        environment.as_ptr().cast::<c_void>(), cwd.as_ptr(), &startup.StartupInfo, &mut process) })?;
    let _thread = owned(process.hThread)?;
    Ok((Child(owned(process.hProcess)?), stdin, stdout, job))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};

    const ROLE: &str = "REPOGRAPH_JOB_TEST_ROLE";
    const FIXTURE: [&str; 3] = ["--exact", "plugins::process::windows::tests::child_tree_fixture", "--nocapture"];

    #[test]
    fn child_tree_fixture() {
        match std::env::var(ROLE).as_deref() {
            Ok("parent") => {
                let mut text = String::new();
                std::io::stdin().read_line(&mut text).unwrap();
                assert_eq!(text.trim(), "start");
                let mut leaf = std::process::Command::new(std::env::current_exe().unwrap()).args(FIXTURE).env(ROLE, "leaf")
                    .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap();
                println!("leaf:{}", leaf.id());
                leaf.wait().unwrap();
                std::thread::sleep(Duration::from_secs(30));
            }
            Ok("leaf") => std::thread::sleep(Duration::from_secs(30)),
            _ => (),
        }
    }

    #[tokio::test]
    async fn job_close_kills_runner_and_grandchild() {
        let cwd = tempfile::tempdir().unwrap();
        let mut env = vec![(ROLE, "parent".into())];
        if let Some(value) = std::env::var_os("SystemRoot") { env.push(("SYSTEMROOT", value)); }
        let spec = CommandSpec { executable: std::env::current_exe().unwrap(), args: FIXTURE.into_iter().map(Into::into).collect(), env, cwd: cwd.path().into() };
        let (child, mut stdin, stdout, job) = spawn(&spec).unwrap();
        stdin.write_all(b"start\n").await.unwrap();
        drop(stdin);
        let leaf = tokio::time::timeout(Duration::from_secs(10), async {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                let line = lines.next_line().await.unwrap().expect("runner started grandchild");
                if let Some((_, pid)) = line.split_once("leaf:") { break pid.parse::<u32>().unwrap(); }
            }
        }).await.unwrap();
        let leaf = owned(unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, leaf) }).unwrap();
        assert_eq!(unsafe { WaitForSingleObject(child.0.as_raw_handle(), 0) }, WAIT_TIMEOUT);
        assert_eq!(unsafe { WaitForSingleObject(leaf.as_raw_handle(), 0) }, WAIT_TIMEOUT);
        drop(job);
        tokio::time::timeout(Duration::from_secs(5), child.wait()).await.unwrap().unwrap();
        let leaf = tokio::task::spawn_blocking(move || unsafe { WaitForSingleObject(leaf.as_raw_handle(), 5_000) });
        assert_eq!(leaf.await.unwrap(), WAIT_OBJECT_0);
    }
}
