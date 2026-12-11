use crate::error::{DomainError, missing};
use anyhow::Result;
use image::{DynamicImage, ImageFormat, ImageReader};
use crate::platform::{nonblocking_pipe, pipe_read};
use std::{
    fs::File,
    io::{Cursor, ErrorKind},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const TIME_LIMIT: Duration = Duration::from_secs(10);
const OUTPUT_LIMIT: usize = 16 * 1024 * 1024;

fn capture(mut command: Command, timeout: Duration, max: usize) -> Result<Vec<u8>> {
    let deadline = Instant::now() + timeout;
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| missing(crate::tr!("thumbs.poster_failed", error = e)))?;
    let run = (|| {
        let mut pipe = child.stdout.take().expect("configured piped stdout");
        nonblocking_pipe(&pipe)?;
        let mut buf = [0; 16 * 1024];
        let mut bytes = Vec::new();
        let mut eof = false;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(DomainError::Undecodable(crate::tr!("thumbs.poster_timeout").into()).into());
            }
            if !eof {
                match pipe_read(&mut pipe, &mut buf) {
                    Ok(0) => eof = true,
                    Ok(n) if n <= max - bytes.len() => {
                        bytes.extend_from_slice(&buf[..n]);
                        continue;
                    }
                    Ok(_) => {
                        return Err(DomainError::Undecodable(
                            crate::tr!("thumbs.poster_limit").into(),
                        )
                        .into());
                    }
                    Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                    Err(e) if e.kind() == ErrorKind::WouldBlock => (),
                    Err(e) => return Err(e.into()),
                }
            }
            if eof && let Some(status) = child.try_wait()? {
                if status.success() {
                    return Ok(bytes);
                }
                return Err(DomainError::Undecodable(crate::tr!("thumbs.no_frame").into()).into());
            }
            std::thread::sleep(left.min(Duration::from_millis(5)));
        }
    })();
    if run.is_err() {
        let _ = child.kill();
        child.wait()?;
    }
    run
}

pub(super) fn frame(input: &File, webm: bool, w: u32) -> Result<DynamicImage> {
    let format = if webm { "matroska" } else { "mov" };
    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        #[cfg(not(windows))]
        "file,pipe",
        #[cfg(windows)]
        "file,pipe,fd",
        "-threads",
        "1",
        "-filter_threads",
        "1",
        "-f",
        format,
        "-i",
        #[cfg(target_os = "linux")]
        "/proc/self/fd/0",
        #[cfg(target_os = "macos")]
        "/dev/fd/0",
        #[cfg(windows)]
        "fd:",
        "-an",
        "-sn",
        "-dn",
        "-frames:v",
        "1",
        "-vf",
        &format!("scale='min({w},iw)':-1"),
        "-f",
        "image2pipe",
        "-c:v",
        "png",
        "pipe:1",
    ])
    .stdin(Stdio::from(input.try_clone()?));
    let output = capture(cmd, TIME_LIMIT, OUTPUT_LIMIT)?;
    super::encode::decode(ImageReader::with_format(
        Cursor::new(output),
        ImageFormat::Png,
    ))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn poster_worker_kills_and_reaps_on_timeout_or_output_limit() {
        let mut sleeper = Command::new("sleep");
        sleeper.arg("8");
        let started = Instant::now();
        assert!(
            capture(sleeper, Duration::from_millis(60), 16)
                .unwrap_err()
                .to_string()
                .contains("timed out")
        );
        assert!(started.elapsed() < Duration::from_secs(3));
        let err = capture(Command::new("yes"), Duration::from_secs(2), 64).unwrap_err();
        assert!(err.to_string().contains("output limit"));
    }
}
